import {
  AgentRunner,
  FileStore,
  type BoundResource,
  type LineEnd,
  lineOutOfStep,
  Resources,
  type RunnableStep,
  type SelectedModel,
  MODEL_BINDING_DEFAULTS,
  selectModel,
  type TaskFile,
  type TaskNote,
  Tasks,
  type Travelled,
  WorkflowComments,
  type WorkflowGraph,
} from "@jive-sh/workflow-platform";
import { Array, Cause, Effect, Exit, Layer, Option, pipe, Record, Schema, Struct } from "effect";
import type { CommentReaction } from "jive-resource-provider-git-host";
import { conversationRef, DOCUMENT_SOURCE, parseRef, replyRef } from "../sources/document";
import { commentRef, PULL_REQUEST_SOURCE } from "../sources/pull-request";
import { STYLE_JUDGE } from "../steps/shared";

type Comment = WorkflowComments.WorkflowComment;
type StoredComment = Comment & { readonly conversation: string; readonly maybeKey: Option.Option<string> };

/**
 * A source's comments in memory, behaving as the organization's server does: one reply per conversation and key, a
 * reaction put on or taken off once, and an edit only of the agent's own reply. It records every write.
 */
export class FakeComments implements WorkflowComments.IWorkflowComments {
  readonly comments: Array<StoredComment> = [];
  readonly writes: Array<string> = [];
  /** The writes the server fails now, as one that can't be reached: each fails with `WorkflowCommentsCallFailed`. */
  readonly refusing = new Set<"reply" | "edit">();
  private next = 1;

  constructor(
    readonly place: WorkflowComments.CommentConversation["place"] = {
      workflow: "skillRefinement",
      version: { kind: "current" },
      element: "step:judge",
      link: "https://jive.sh/comments",
      graph: { name: "skillRefinement" },
    },
  ) {}

  /** A person's comment, or an agent's post, that starts a conversation of its own. */
  add(input: { readonly author: Comment["author"]; readonly text: string }): string {
    return this.addTo({ ...input, conversation: `c${this.next}` });
  }

  /** The same in the conversation that `conversation` started. */
  addTo(input: { readonly author: Comment["author"]; readonly text: string; readonly conversation: string }): string {
    return this.store({ ...input, maybeKey: Option.none() });
  }

  private store(input: Pick<StoredComment, "author" | "text" | "conversation" | "maybeKey">): string {
    const id = `c${this.next++}`;
    this.comments.push({ ...input, id, createdAt: this.next, reactions: [], maybeEditedAt: Option.none() });
    return id;
  }

  personReacts(input: { readonly comment: string; readonly emoji: string }) {
    this.reactBy({ ...input, by: { kind: "person", account: "member" } });
  }

  reactBy({ comment: id, ...reaction }: { readonly comment: string } & WorkflowComments.CommentReaction) {
    const comment = this.find(id);
    this.replace({ ...comment, reactions: [...comment.reactions, reaction] });
  }

  find(id: string) {
    return Option.getOrThrowWith(
      Array.findFirst(this.comments, (one) => one.id === id),
      () => new Error(`no comment ${id}`),
    );
  }

  /** The words of a comment changed, as the server lets only a comment's author, or a run of the workflow whose agent posted it. */
  rewrite(input: { readonly comment: string; readonly text: string }) {
    this.replace({ ...this.find(input.comment), text: input.text, maybeEditedAt: Option.some(this.next++) });
  }

  private replace(comment: StoredComment) {
    this.comments[this.comments.findIndex((one) => one.id === comment.id)] = comment;
  }

  *get(input: { readonly comment: string }) {
    const comment = this.find(input.comment);
    const strip = (stored: StoredComment): Comment => Struct.omit(stored, ["conversation", "maybeKey"]);
    return {
      place: this.place,
      conversation: comment.conversation,
      comment: strip(comment),
      comments: this.comments.filter((one) => one.conversation === comment.conversation).map(strip),
    };
  }

  *react(input: { readonly comment: string; readonly agent: string; readonly emoji: string; readonly on: boolean }) {
    const comment = this.find(input.comment);
    const has = comment.reactions.some((r) => r.emoji === input.emoji && r.by.kind === "agent" && r.by.agent === input.agent);
    if (has === input.on) return;
    this.writes.push(`${input.on ? "react" : "unreact"} ${input.emoji} ${input.comment}`);
    this.replace({
      ...comment,
      reactions: input.on
        ? [...comment.reactions, { emoji: input.emoji, by: { kind: "agent", agent: input.agent } }]
        : comment.reactions.filter((r) => !(r.emoji === input.emoji && r.by.kind === "agent" && r.by.agent === input.agent)),
    });
  }

  *reply(input: {
    readonly conversation: string;
    readonly agent: string;
    readonly text: string;
    readonly key: string;
  }): Effect.fn.Return<{ readonly comment: string; readonly created: boolean }, WorkflowComments.WorkflowCommentsCallFailed> {
    if (this.refusing.has("reply")) return yield* Effect.fail(new WorkflowComments.WorkflowCommentsCallFailed({ call: "reply", cause: "unreachable" }));
    const maybeBefore = Array.findFirst(this.comments, (one) => one.conversation === input.conversation && Option.contains(one.maybeKey, input.key));
    if (Option.isSome(maybeBefore)) return { comment: maybeBefore.value.id, created: false };
    const author = { kind: "agent", agent: input.agent, workflow: "commentAnswering", run: "run" } as const;
    const id = this.store({ author, text: input.text, conversation: input.conversation, maybeKey: Option.some(input.key) });
    this.writes.push(`reply ${id}`);
    return { comment: id, created: true };
  }

  *edit(input: { readonly comment: string; readonly text: string }): Effect.fn.Return<void, WorkflowComments.WorkflowCommentsCallFailed> {
    if (this.refusing.has("edit")) return yield* Effect.fail(new WorkflowComments.WorkflowCommentsCallFailed({ call: "edit", cause: "unreachable" }));
    const comment = this.find(input.comment);
    if (comment.author.kind !== "agent") return yield* Effect.fail(new WorkflowComments.WorkflowCommentsCallFailed({ call: "edit", cause: "not the agent's" }));
    this.writes.push(`edit ${input.comment}`);
    this.replace({ ...comment, text: input.text, maybeEditedAt: Option.some(this.next++) });
  }
}

/** What a scripted fake gives its `call`th call, counted from 1: the next entry of its script, or the last one from then on. */
const scripted = <A>({ script, call }: { readonly script: ReadonlyArray<A>; readonly call: number }) => Array.get(script, Math.min(call, script.length) - 1);

/**
 * An agent that answers each call with the next of `outputs`, recording what it was asked. One with no outputs answers
 * nothing. With `maybeFailure`, every call after `outputs` fails with it as the cause, as a provider that stopped answering.
 */
export class ScriptedAgent implements AgentRunner.IAgentRunner {
  readonly maybeForResource = Option.none();
  readonly asked: Array<AgentRunner.AgentRunInput> = [];
  constructor(
    private readonly outputs: ReadonlyArray<string>,
    private readonly maybeFailure: Option.Option<string> = Option.none(),
  ) {}
  *run(input: AgentRunner.AgentRunInput) {
    this.asked.push(input);
    const isScripted = Option.isNone(this.maybeFailure) || this.asked.length <= this.outputs.length;
    const output = yield* Effect.fromOption(
      Option.filter(scripted({ script: this.outputs, call: this.asked.length }), () => isScripted),
      () => new AgentRunner.AgentRunFailed({ cause: Option.getOrElse(this.maybeFailure, () => "no output is scripted") }),
    );
    return {
      output,
      agent: "scripted",
      transcript: { name: "transcript.json", ref: "t" },
      stoppedAtTurnLimit: false,
      maybeUsage: Option.none(),
      spend: { fresh: 0, cacheWrite: 0, cacheRead: 0, output: 0, requests: 1, costUsd: 0 },
    };
  }
}

const ClassifyArguments = Schema.Struct({
  state: Schema.Unknown,
  questions: Schema.Record(
    Schema.String,
    Schema.Struct({ type: Schema.String, instructions: Schema.String, criteria: Schema.Record(Schema.String, Schema.Unknown) }),
  ),
});

/**
 * The organization's classifier as a step's `Resources` reaches it: each `classifiers.classify` call answers every
 * question with its first (passing) option, except those the call's entry in `failing` names, by key, with the option
 * chosen. A call to any other resource or function is refused (`ResourceCallRefused`), as the worker refuses one outside
 * what the run may reach (platform 6.11.0); arguments the classifier can't read get no answer (`ResourceCallFailed`). It
 * records each call's arguments.
 */
export class ScriptedJev implements Resources.IResources {
  readonly asked: Array<typeof ClassifyArguments.Type> = [];
  constructor(private readonly failing: ReadonlyArray<Readonly<Record<string, string>>> = []) {}
  *call(input: Parameters<Resources.IResources["call"]>[0]) {
    const call = `${input.module}.${input.function}`;
    if (input.resource !== STYLE_JUDGE || call !== "classifiers.classify") {
      const refusal = { tag: "OutsideStepAccess", message: "not the style judge's classify" };
      return yield* Effect.fail(new Resources.ResourceCallRefused({ resource: input.resource, call, refusal }));
    }
    const failed = (cause: unknown) => new Resources.ResourceCallFailed({ resource: input.resource, call, cause });
    const { args } = yield* pipe(Schema.decodeUnknownEffect(Schema.Struct({ args: ClassifyArguments }))(input), Effect.mapError(failed));
    this.asked.push(args);
    const failing = Option.getOrElse(scripted({ script: this.failing, call: this.asked.length }), (): Readonly<Record<string, string>> => ({}));
    const answers = Record.map(args.questions, ({ criteria }, key) => {
      const labels = Object.keys(criteria);
      const choice = Option.getOrThrow(Option.orElse(Record.get(failing, key), () => Array.head(labels)));
      return { choice, confidence: 0.9, probabilities: Object.fromEntries(labels.map((label) => [label, label === choice ? 0.9 : 0.1 / (labels.length - 1)])) };
    });
    return { status: "classified", answers, model: "jev-scripted", inputTokens: 1, outputTokens: 1 };
  }
}

/** A conversation comment on a pull request, as a git host keeps it. */
interface HostComment {
  readonly id: string;
  readonly number: number;
  readonly author: string;
  readonly body: string;
  readonly byConnection: boolean;
  readonly maybeKey: Option.Option<string>;
  readonly reactions: ReadonlyArray<{ readonly reaction: CommentReaction; readonly by: string }>;
  /** When it was posted, and when its words last changed, as the host counts time. */
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** What a connector sends for a field it has no value for, as JSON writes it: null, which this code never writes itself. */
export const NONE_ON_WIRE = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown))("null");

const ConversationArgs = Schema.Struct({ number: Schema.Number });
const ReplyArgs = Schema.Struct({ number: Schema.Number, key: Schema.String, body: Schema.String });
const EditArgs = Schema.Struct({ comment: Schema.String, body: Schema.String });
const ReactArgs = Schema.Struct({
  comment: Schema.String,
  reaction: Schema.Literals(["+1", "-1", "laugh", "confused", "heart", "hooray", "rocket", "eyes"]),
  on: Schema.Boolean,
});
const PermissionArgs = Schema.Struct({ login: Schema.String });

/**
 * The repository a workflow's `repository` resource is bound to, as its git-host connector answers a step's calls: one
 * reply per pull request and key among the connection's own comments, a reaction put on or taken off once, an edit only
 * of the connection's own comment, and each account's role. It records every write, and every call it is asked.
 */
export class FakePullRequests implements Resources.IResources {
  readonly comments: Array<HostComment> = [];
  readonly writes: Array<string> = [];
  readonly calls: Array<string> = [];
  readonly roles = new Map<string, "administer" | "write" | "read" | "none">();
  /** The title and description of every pull request, as whoever opened it wrote them. */
  title = "Fix links";
  description = "Fixes the broken links.";
  private next = 901;
  /** The host's clock, one tick a write. */
  private now = 1;

  constructor(
    readonly repository = "acme/site",
    readonly login = "jive-acme",
  ) {}

  /** The run's binding of the workflow's `repository` resource to this repository. */
  get bound(): BoundResource {
    return { connection: "github", provider: "git-host", type: "repository", instance: this.repository, immutableId: "1296269" };
  }

  /** A comment on pull request `number`, by its id as a task holds it. The connection's own, with a key, is the agent's. */
  add(input: { readonly number: number; readonly author: string; readonly body: string }): string {
    return this.store({ ...input, byConnection: input.author === this.login, maybeKey: Option.none() });
  }

  /** `by` reacts to the comment whose id a task holds. */
  react(input: { readonly comment: string; readonly reaction: CommentReaction; readonly by: string }) {
    const comment = this.find(input.comment);
    this.replace({ ...comment, reactions: [...comment.reactions, { reaction: input.reaction, by: input.by }] });
  }

  /** The comment whose id a task holds, or whose id the host gave it. */
  find(id: string): HostComment {
    return Option.getOrThrowWith(
      Array.findFirst(this.comments, (one) => one.id === id || commentRef({ repository: this.repository, number: one.number, comment: one.id }) === id),
      () => new Error(`no comment ${id}`),
    );
  }

  /** Someone who may edit the comment whose id a task holds, as the host lets its author and those who may push, changes its words. */
  editBy(input: { readonly comment: string; readonly body: string }) {
    this.replace({ ...this.find(input.comment), body: input.body, updatedAt: ++this.now });
  }

  private store(input: Omit<HostComment, "id" | "reactions" | "createdAt" | "updatedAt">): string {
    const id = String(this.next++);
    const at = ++this.now;
    this.comments.push({ ...input, id, reactions: [], createdAt: at, updatedAt: at });
    return commentRef({ repository: this.repository, number: input.number, comment: id });
  }

  private replace(comment: HostComment) {
    this.comments[this.comments.findIndex((one) => one.id === comment.id)] = comment;
  }

  *call(input: Parameters<Resources.IResources["call"]>[0]) {
    const failed = (cause: unknown) => new Resources.ResourceCallFailed({ resource: input.resource, call: `${input.module}.${input.function}`, cause });
    if (input.resource !== PULL_REQUEST_SOURCE || input.module !== "repositories") return yield* Effect.fail(failed("not the bound repository"));
    this.calls.push(input.function);
    switch (input.function) {
      case "pullRequestConversation": {
        const { number } = yield* pipe(Schema.decodeUnknownEffect(ConversationArgs)(input.args), Effect.mapError(failed));
        const comments = this.comments.filter((one) => one.number === number);
        if (comments.length === 0) return { status: "missing" };
        return {
          status: "found",
          pullRequest: {
            number,
            title: this.title,
            body: this.description,
            state: "open",
            url: `https://github.com/${this.repository}/pull/${number}`,
          },
          account: { login: this.login },
          comments: comments.map((one) => ({
            id: one.id,
            author: one.author,
            body: one.body,
            createdAt: one.createdAt,
            updatedAt: one.updatedAt,
            url: `https://github.com/${this.repository}/pull/${number}#issuecomment-${one.id}`,
            byConnection: one.byConnection,
            key: Option.getOrElse(one.maybeKey, () => NONE_ON_WIRE),
            reactions: one.reactions,
          })),
        };
      }
      case "replyToPullRequest": {
        const { number, key, body } = yield* pipe(Schema.decodeUnknownEffect(ReplyArgs)(input.args), Effect.mapError(failed));
        const url = (id: string) => `https://github.com/${this.repository}/pull/${number}#issuecomment-${id}`;
        const maybeBefore = Array.findFirst(this.comments, (one) => one.number === number && one.byConnection && Option.contains(one.maybeKey, key));
        if (Option.isSome(maybeBefore)) return { status: "alreadyPosted", comment: maybeBefore.value.id, url: url(maybeBefore.value.id) };
        const ref = this.store({ number, author: this.login, body, byConnection: true, maybeKey: Option.some(key) });
        this.writes.push(`reply ${ref}`);
        const posted = this.find(ref);
        return { status: "posted", comment: posted.id, url: url(posted.id) };
      }
      case "editPullRequestComment": {
        const { comment, body } = yield* pipe(Schema.decodeUnknownEffect(EditArgs)(input.args), Effect.mapError(failed));
        const found = this.find(comment);
        if (!found.byConnection) return { status: "notOwn" };
        this.writes.push(`edit ${found.id}`);
        this.replace({ ...found, body, updatedAt: ++this.now });
        return { status: "edited" };
      }
      case "reactToPullRequestComment": {
        const { comment, reaction, on } = yield* pipe(Schema.decodeUnknownEffect(ReactArgs)(input.args), Effect.mapError(failed));
        const found = this.find(comment);
        const has = found.reactions.some((one) => one.reaction === reaction && one.by === this.login);
        if (has !== on) {
          this.writes.push(`${on ? "react" : "unreact"} ${reaction} ${found.id}`);
          const others = found.reactions.filter((one) => !(one.reaction === reaction && one.by === this.login));
          this.replace({ ...found, reactions: on ? [...found.reactions, { reaction, by: this.login }] : others });
        }
        return { status: "reacted" };
      }
      case "accountPermission": {
        const { login } = yield* pipe(Schema.decodeUnknownEffect(PermissionArgs)(input.args), Effect.mapError(failed));
        return { status: "found", role: Option.getOrElse(Option.fromUndefinedOr(this.roles.get(login)), () => "none" as const) };
      }
    }
    return yield* Effect.fail(failed(`no function ${input.function}`));
  }
}

/** One post of a document comment's conversation, as a document host keeps it: the comment that starts it, or a reply. */
interface DocumentPost {
  readonly id: string;
  readonly author: string;
  readonly byConnection: boolean;
  readonly text: string;
  readonly maybeKey: Option.Option<string>;
  /** When it was posted, and when its words last changed, as the host counts time. */
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** A comment on a document and its replies, oldest first. */
interface DocumentThread {
  readonly id: string;
  readonly resolved: boolean;
  readonly maybeQuoted: Option.Option<string>;
  readonly comment: DocumentPost;
  readonly replies: ReadonlyArray<DocumentPost>;
}

const ThreadArgs = Schema.Struct({ comment: Schema.String });
const DocumentReplyArgs = Schema.Struct({ comment: Schema.String, key: Schema.String, text: Schema.String });
const OwnReplyArgs = Schema.Struct({ comment: Schema.String, reply: Schema.String });
const EditReplyArgs = Schema.Struct({ ...OwnReplyArgs.fields, text: Schema.String });

/**
 * The document a workflow's `document` resource is bound to, as its connector answers a step's calls: one reply per
 * comment and key among the connected account's own keyed replies, a key read only from those, and a removal or an edit
 * only of such a reply. The connected account is `connectedAs`'s own, so what that person types is written by the
 * connected account too, with no key. It records every write, and every call it is asked.
 */
export class FakeDocument implements Resources.IResources {
  threads: ReadonlyArray<DocumentThread> = [];
  readonly writes: Array<string> = [];
  readonly calls: Array<string> = [];
  private next = 1;
  /** The host's clock, one tick a write. */
  private now = 1;

  constructor(
    readonly document = "d0c",
    readonly connectedAs = "Alex",
  ) {}

  /** The run's binding of the workflow's `document` resource to this document. */
  get bound(): BoundResource {
    return { connection: "documents", provider: "document", type: "document", instance: this.document };
  }

  /** A comment on the document, anchored to `maybeQuoted`, by its id as a task holds it. */
  comment(input: { readonly author: string; readonly text: string; readonly maybeQuoted: Option.Option<string> }): string {
    const id = `k${this.next++}`;
    const comment = this.post({ id, author: input.author, text: input.text, maybeKey: Option.none() });
    this.threads = [...this.threads, { id, resolved: false, maybeQuoted: input.maybeQuoted, comment, replies: [] }];
    return conversationRef({ document: this.document, conversation: id });
  }

  /** A person's reply to the comment whose id a task holds, by its id as a task holds it. */
  reply(input: { readonly comment: string; readonly author: string; readonly text: string }): string {
    return this.store({ ...input, maybeKey: Option.none() });
  }

  /** A person's reply that carries a key all the same, as a provider that read one from anyone's reply would answer it. */
  replyWithKey(input: { readonly comment: string; readonly author: string; readonly text: string; readonly key: string }): string {
    const { key, ...reply } = input;
    return this.store({ ...reply, maybeKey: Option.some(key) });
  }

  /** The conversation of the comment or reply whose id a task holds. */
  thread(ref: string): DocumentThread {
    return Option.getOrThrowWith(
      Option.flatMap(parseRef(ref), (at) => this.threadOf(at.conversation)),
      () => new Error(`no comment ${ref}`),
    );
  }

  /** The reply whose id a task holds. */
  find(ref: string): DocumentPost {
    return Option.getOrThrowWith(
      Option.flatMap(parseRef(ref), (at) => Option.flatMap(at.maybeReply, (reply) => Array.findFirst(this.thread(ref).replies, (one) => one.id === reply))),
      () => new Error(`no reply ${ref}`),
    );
  }

  /** The connected person, the only one the host lets edit the connected account's replies, changes the words of the reply whose id a task holds. */
  editBy(input: { readonly reply: string; readonly text: string }) {
    const thread = this.thread(input.reply);
    const { id } = this.find(input.reply);
    this.replace({ ...thread, replies: thread.replies.map((one) => (one.id === id ? { ...one, text: input.text, updatedAt: ++this.now } : one)) });
  }

  /** Someone resolves the conversation of the comment whose id a task holds. */
  resolve(comment: string) {
    this.replace({ ...this.thread(comment), resolved: true });
  }

  /** Someone deletes the comment whose id a task holds, and its conversation with it. */
  remove(comment: string) {
    const { id } = this.thread(comment);
    this.threads = this.threads.filter((one) => one.id !== id);
  }

  /** The replies the connected account posted under `key` on the comment whose id a task holds. */
  keyed(input: { readonly comment: string; readonly key: string }): ReadonlyArray<DocumentPost> {
    return this.thread(input.comment).replies.filter((one) => one.byConnection && Option.contains(one.maybeKey, input.key));
  }

  private threadOf(id: string): Option.Option<DocumentThread> {
    return Array.findFirst(this.threads, (one) => one.id === id);
  }

  private post(input: Omit<DocumentPost, "byConnection" | "createdAt" | "updatedAt">): DocumentPost {
    const at = ++this.now;
    return { ...input, byConnection: input.author === this.connectedAs, createdAt: at, updatedAt: at };
  }

  private store(input: { readonly comment: string; readonly author: string; readonly text: string; readonly maybeKey: Option.Option<string> }): string {
    const thread = this.thread(input.comment);
    const id = `r${this.next++}`;
    this.replace({ ...thread, replies: [...thread.replies, this.post({ id, author: input.author, text: input.text, maybeKey: input.maybeKey })] });
    return replyRef({ document: this.document, conversation: thread.id, reply: id });
  }

  private replace(thread: DocumentThread) {
    this.threads = this.threads.map((one) => (one.id === thread.id ? thread : one));
  }

  /** The reply a call names, where the connector may change it: there, and the connected account's with a key. */
  private own(input: { readonly comment: string; readonly reply: string }) {
    const maybeThread = this.threadOf(input.comment);
    const maybeReply = Option.flatMap(maybeThread, (thread) => Array.findFirst(thread.replies, (one) => one.id === input.reply));
    if (Option.isNone(maybeThread) || Option.isNone(maybeReply)) return { status: "noReply" as const };
    if (!maybeReply.value.byConnection || Option.isNone(maybeReply.value.maybeKey)) return { status: "notOwn" as const };
    return { status: "own" as const, thread: maybeThread.value, ref: replyRef({ document: this.document, conversation: input.comment, reply: input.reply }) };
  }

  *call(input: Parameters<Resources.IResources["call"]>[0]) {
    const failed = (cause: unknown) => new Resources.ResourceCallFailed({ resource: input.resource, call: `${input.module}.${input.function}`, cause });
    if (input.resource !== DOCUMENT_SOURCE || input.module !== "documents") return yield* Effect.fail(failed("not the bound document"));
    this.calls.push(input.function);
    switch (input.function) {
      case "readComment": {
        const { comment } = yield* pipe(Schema.decodeUnknownEffect(ThreadArgs)(input.args), Effect.mapError(failed));
        const maybeThread = this.threadOf(comment);
        if (Option.isNone(maybeThread)) return { status: "noComment" };
        const thread = maybeThread.value;
        const asRead = (post: DocumentPost) => ({
          id: post.id,
          author: { name: post.author, byConnection: post.byConnection },
          text: post.text,
          createdAt: post.createdAt,
          updatedAt: post.updatedAt,
          key: Option.getOrElse(post.maybeKey, () => NONE_ON_WIRE),
        });
        return {
          status: "found",
          url: `https://docs.example/${this.document}?comment=${thread.id}`,
          resolved: thread.resolved,
          quoted: Option.getOrElse(thread.maybeQuoted, () => NONE_ON_WIRE),
          comment: asRead(thread.comment),
          replies: thread.replies.map(asRead),
        };
      }
      case "replyToComment": {
        const { comment, key, text } = yield* pipe(Schema.decodeUnknownEffect(DocumentReplyArgs)(input.args), Effect.mapError(failed));
        const maybeThread = this.threadOf(comment);
        if (Option.isNone(maybeThread)) return { status: "noComment" };
        const maybeBefore = Array.findFirst(maybeThread.value.replies, (one) => one.byConnection && Option.contains(one.maybeKey, key));
        if (Option.isSome(maybeBefore)) return { status: "alreadyPosted", reply: maybeBefore.value.id };
        const ref = this.store({
          comment: conversationRef({ document: this.document, conversation: comment }),
          author: this.connectedAs,
          text,
          maybeKey: Option.some(key),
        });
        this.writes.push(`reply ${ref}`);
        return { status: "posted", reply: this.find(ref).id };
      }
      case "removeReply": {
        const asked = yield* pipe(Schema.decodeUnknownEffect(OwnReplyArgs)(input.args), Effect.mapError(failed));
        const found = this.own(asked);
        if (found.status !== "own") return { status: found.status };
        this.writes.push(`remove ${found.ref}`);
        this.replace({ ...found.thread, replies: found.thread.replies.filter((one) => one.id !== asked.reply) });
        return { status: "removed" };
      }
      case "editReply": {
        const { text, ...asked } = yield* pipe(Schema.decodeUnknownEffect(EditReplyArgs)(input.args), Effect.mapError(failed));
        const found = this.own(asked);
        if (found.status !== "own") return { status: found.status };
        this.writes.push(`edit ${found.ref}`);
        this.replace({ ...found.thread, replies: found.thread.replies.map((one) => (one.id === asked.reply ? { ...one, text, updatedAt: ++this.now } : one)) });
        return { status: "edited" };
      }
    }
    return yield* Effect.fail(failed(`no function ${input.function}`));
  }
}

/** The organization's file store in memory. */
export class MemoryFiles implements FileStore.IFileStore {
  private readonly bytes = new Map<string, Uint8Array>();
  private next = 1;
  *write(input: { readonly name: string; readonly bytes: Uint8Array }) {
    const ref = `f${this.next++}`;
    this.bytes.set(ref, input.bytes);
    return { name: input.name, ref };
  }
  *read(file: TaskFile) {
    return yield* Effect.fromOption(
      Option.fromUndefinedOr(this.bytes.get(file.ref)),
      () => new FileStore.FileStoreError({ file: file.name, cause: "missing" }),
    );
  }
}

/**
 * The keys a workflow's tasks hold, as the platform's component keeps them (`Tasks.claimKey`, 8.8.0): one task per key,
 * which the runs of several tasks share as they share the organization's server.
 */
export class KeyClaims {
  /** The task that holds each key. */
  readonly holders = new Map<string, string>();

  /**
   * A claim of `key` for `taskId`, answered as the component answers it. The task holds the key when it held it already,
   * when no task does, or when the task that does ended at one of `takeOverFrom` or is none of `others`, where every
   * other task of the workflow is as `Tasks.find` reads it. Otherwise that task holds it, and is told with where it is.
   * A name in `takeOverFrom` that is no end state of the workflow is refused, and so is a task's key past
   * `Tasks.MOST_CLAIMS_PER_TASK`.
   */
  *claim(input: {
    readonly graph: WorkflowGraph;
    readonly taskId: string;
    readonly key: string;
    readonly takeOverFrom: ReadonlyArray<string>;
    readonly others: ReadonlyArray<Tasks.FoundTask>;
  }): Effect.fn.Return<Tasks.KeyClaim, Tasks.TasksCallFailed> {
    const { taskId, key } = input;
    const notEnds = input.takeOverFrom.filter((end) => !input.graph.endStates.includes(end));
    if (notEnds.length > 0) return yield* Effect.fail(new Tasks.TasksCallFailed({ cause: `NotAnEndState: ${notEnds.join(", ")}` }));
    const maybeHolder = Option.fromUndefinedOr(this.holders.get(key));
    if (Option.contains(maybeHolder, taskId)) return { kind: "held" };
    const held = [...this.holders.values()].filter((holder) => holder === taskId);
    if (held.length >= Tasks.MOST_CLAIMS_PER_TASK) return yield* Effect.fail(new Tasks.TasksCallFailed({ cause: "TooManyClaims" }));
    const maybeKeeping = pipe(
      maybeHolder,
      Option.flatMap((holder) => Array.findFirst(input.others, (other) => other.taskId === holder)),
      Option.filter(({ at }) => !("end" in at && input.takeOverFrom.includes(at.end))),
    );
    if (Option.isSome(maybeKeeping)) return { kind: "heldByOther", taskId: maybeKeeping.value.taskId, at: maybeKeeping.value.at };
    this.holders.set(key, taskId);
    return { kind: "held" };
  }
}

/** What the organization gives the steps of one workflow. */
interface Organization {
  readonly comments: FakeComments;
  readonly agent: ScriptedAgent;
  /** The style judge. */
  readonly jev: ScriptedJev;
  readonly files: MemoryFiles;
  /** The repository the workflow is bound to, whose pull requests' comments it answers. */
  readonly gitHost: FakePullRequests;
  /** The document the workflow is bound to, whose comments it answers; none where the organization binds no document. */
  readonly maybeDocument: Option.Option<FakeDocument>;
  /** The workflow's other tasks, as `Tasks.find` reads them: each matched by every field its `where` names. */
  readonly otherTasks: () => ReadonlyArray<Tasks.FoundTask>;
  /** The keys the workflow's tasks hold (`Tasks.claimKey`), where a holder is found among `otherTasks`. */
  readonly claims: KeyClaims;
}
type Services = WorkflowComments.WorkflowComments | AgentRunner.AgentRunner | FileStore.FileStore | Resources.Resources | Tasks.Tasks;

const StoredFields = Schema.Record(Schema.String, Schema.Unknown);
type StoredFields = typeof StoredFields.Type;

/**
 * Whether a task at `place` is at `at`, as the server narrows a search: in front of a step means on a line into it or in
 * its manual-entry queue.
 */
const isAt = (input: { readonly graph: WorkflowGraph; readonly place: Tasks.TaskPlace; readonly at: Tasks.TasksAt }): boolean => {
  const { graph, place, at } = input;
  if ("inFrontOf" in at) {
    const into = graph.lines.filter((line) => "step" in line.to && line.to.step === at.inFrontOf).map((line) => line.id);
    return ("line" in place && into.includes(place.line)) || ("manual" in place && place.manual === at.inFrontOf);
  }
  if ("step" in at) return "step" in place && place.step === at.step;
  if ("end" in at) return "end" in place && place.end === at.end;
  return "line" in place && place.line === at.line;
};

/** The services a run of the task `taskId` is given. */
const servicesOf = ({ organization, graph, taskId }: { readonly organization: Organization; readonly graph: WorkflowGraph; readonly taskId: string }) =>
  Layer.mergeAll(
    Layer.succeed(WorkflowComments.WorkflowComments, organization.comments),
    Layer.succeed(AgentRunner.AgentRunner, organization.agent),
    Layer.succeed(FileStore.FileStore, organization.files),
    Layer.succeed(Resources.Resources, {
      *call(input) {
        if (input.resource === PULL_REQUEST_SOURCE) return yield* organization.gitHost.call(input);
        if (input.resource !== DOCUMENT_SOURCE) return yield* organization.jev.call(input);
        // As the worker refuses a call to a resource the organization bound nothing to.
        const fake = yield* Effect.fromOption(
          organization.maybeDocument,
          () => new Resources.ResourceCallFailed({ resource: input.resource, call: input.function, cause: "no document is bound" }),
        );
        return yield* fake.call(input);
      },
    }),
    Layer.succeed(Tasks.Tasks, {
      *find(query) {
        const where = Option.getOrElse(query.maybeWhere, (): StoredFields => ({}));
        const isFound = (one: Tasks.FoundTask) => {
          const fields = Schema.decodeUnknownSync(StoredFields)(one.fields);
          const isThere = Option.match(query.maybeAt, { onNone: () => true, onSome: (at) => isAt({ graph, place: one.at, at }) });
          return isThere && Object.entries(where).every(([key, value]) => Option.contains(Record.get(fields, key), value));
        };
        return organization.otherTasks().filter(isFound).slice(0, query.limit);
      },
      *claimKey(input) {
        return yield* organization.claims.claim({ ...input, graph, taskId, others: organization.otherTasks() });
      },
    }),
  );

/** A task as Convex keeps it between two steps: its fields as JSON, encoded by the workflow's task schema. */
export interface StoredTask {
  readonly fields: StoredFields;
  readonly files: ReadonlyArray<TaskFile>;
  readonly notes: ReadonlyArray<TaskNote>;
}

/** What running a compiled workflow takes of it. `Fields` is a task as its steps see it. */
interface RunnableWorkflow<Fields> {
  readonly graph: WorkflowGraph;
  readonly task: { readonly fields: Schema.Codec<Fields, object> };
  readonly runnableSteps: Readonly<Record<string, RunnableStep<Fields, string, Services>>>;
}

/**
 * Runs one step's own code on a stored task, as the platform's worker does: it decodes the fields with the workflow's task
 * schema, lays the fields the step changed over them, encodes them all again and keeps the files the step wrote.
 */
export const runStep = <Fields extends object>(input: {
  readonly workflow: RunnableWorkflow<Fields>;
  readonly organization: Organization;
  readonly step: string;
  readonly taskId: string;
  readonly task: StoredTask;
  readonly maybeModelChoice: Option.Option<SelectedModel>;
}) =>
  pipe(
    Effect.gen(function* () {
      const { task } = input;
      const step = yield* Effect.fromOption(Record.get(input.workflow.runnableSteps, input.step));
      const schema = input.workflow.task.fields;
      const fields = yield* Schema.decodeUnknownEffect(schema)(task.fields);
      const outcome = yield* Effect.gen(() =>
        step.run({
          taskId: input.taskId,
          fields,
          files: task.files,
          notes: task.notes,
          lastFingerprint: Option.none(),
          maybeModelChoice: input.maybeModelChoice,
          maybeAffinityBranch: Option.none(),
          maybeGitCheckout: Option.none(),
          // What the organization binds, of what the workflow declares: a source it was installed without gets nothing.
          resources: Record.fromEntries(
            [
              [PULL_REQUEST_SOURCE, input.organization.gitHost.bound] as const,
              ...Option.toArray(Option.map(input.organization.maybeDocument, (fake) => [DOCUMENT_SOURCE, fake.bound] as const)),
            ].filter(([name]) => Option.exists(Option.fromUndefinedOr(input.workflow.graph.resources), (declared) => Record.has(declared, name))),
          ),
        }),
      );
      const stored = yield* Option.match(outcome.maybeFields, {
        onNone: () => Effect.succeed(task.fields),
        onSome: (changed) => Effect.flatMap(Schema.encodeUnknownEffect(schema)({ ...fields, ...changed }), Schema.decodeUnknownEffect(StoredFields)),
      });
      const files = yield* Effect.forEach(outcome.files, (file) => Effect.gen(() => input.organization.files.write(file)));
      return {
        endState: outcome.endState,
        maybeNote: outcome.maybeNote,
        fields: stored,
        files: [...task.files.filter((file) => !files.some(({ name }) => name === file.name)), ...files],
      };
    }),
    Effect.provide(servicesOf({ organization: input.organization, graph: input.workflow.graph, taskId: input.taskId })),
  );

/**
 * One step of `workflow` on a task as the organization stored it, with `draft` as its `reply.json`, on the given
 * repository and document and no agent; answers the run's exit, as the worker records it.
 */
export const runStored = async <Fields extends object>(input: {
  readonly workflow: RunnableWorkflow<Fields>;
  readonly step: string;
  readonly fields: StoredFields;
  readonly draft: string;
  readonly gitHost: FakePullRequests;
  readonly maybeDocument: Option.Option<FakeDocument>;
}) => {
  const files = new MemoryFiles();
  const draft = await Effect.runPromise(Effect.gen(() => files.write({ name: "reply.json", bytes: new TextEncoder().encode(input.draft) })));
  const organization: Organization = {
    comments: new FakeComments(),
    agent: new ScriptedAgent([]),
    jev: new ScriptedJev(),
    files,
    gitHost: input.gitHost,
    maybeDocument: input.maybeDocument,
    otherTasks: () => [],
    claims: new KeyClaims(),
  };
  const task = { fields: input.fields, files: [draft], notes: [] };
  return Effect.runPromiseExit(runStep({ workflow: input.workflow, organization, step: input.step, taskId: "task-1", task, maybeModelChoice: Option.none() }));
};

/** The settings of a run that most tests leave as they are. */
export const RUN_DEFAULTS = {
  /** The model resources no connector offers. Every other one a step declares is granted. */
  unavailable: [],
  /** A step whose code runs twice in a row, as a run whose report was lost is run again, to show it writes nothing twice. */
  maybeRunTwice: Option.none(),
  otherTasks: () => [],
  /** A repository with no pull request comment, for a task whose comment is on a diagram. */
  gitHost: new FakePullRequests(),
  /** No document: the organization binds none, and a task whose comment is on a diagram or a pull request needs none. */
  maybeDocument: Option.none<FakeDocument>(),
  /** Runs before a step's code, as another task acting in between would. */
  beforeStep: () => {},
  /**
   * The steps whose failed runs are tried again as the platform's engine does: up to the step's retry limit, then the task
   * leaves through its `giveUp`, with the note the engine writes. A failed run of any other step fails the test's run.
   */
  retried: [],
  /** The task's id, which its steps and the fakes see. */
  taskId: "task-1",
  /** The keys the workflow's tasks hold; with none, the task's run is given a store of its own, where no task holds one. */
  maybeClaims: Option.none(),
};

/** What one run of a step left: its end state and note, and the task's fields and files after it. */
interface StepDone {
  readonly endState: string;
  readonly maybeNote: Option.Option<string>;
  readonly fields: StoredFields;
  readonly files: ReadonlyArray<TaskFile>;
}

/**
 * One task through the compiled workflow in memory: each step's own code runs on the fakes, and the platform's own
 * `lineOutOfStep` decides what comes next from the workflow's lines, their limits included.
 */
export const runTask = async <Fields extends object>(input: {
  readonly workflow: RunnableWorkflow<Fields>;
  readonly comments: FakeComments;
  readonly agent: ScriptedAgent;
  readonly jev: ScriptedJev;
  readonly fields: { readonly source: string; readonly comment: string; readonly event: "comment" | "reaction" };
  readonly gitHost: FakePullRequests;
  readonly maybeDocument: Option.Option<FakeDocument>;
  readonly unavailable: ReadonlyArray<string>;
  readonly maybeRunTwice: Option.Option<string>;
  readonly otherTasks: Organization["otherTasks"];
  readonly beforeStep: (step: string) => void;
  readonly retried: ReadonlyArray<string>;
  readonly taskId: string;
  readonly maybeClaims: Option.Option<KeyClaims>;
}) => {
  const { graph, runnableSteps } = input.workflow;
  const organization: Organization = {
    comments: input.comments,
    agent: input.agent,
    jev: input.jev,
    files: new MemoryFiles(),
    gitHost: input.gitHost,
    maybeDocument: input.maybeDocument,
    otherTasks: input.otherTasks,
    claims: Option.getOrElse(input.maybeClaims, () => new KeyClaims()),
  };
  let task: StoredTask = { fields: input.fields, files: [], notes: [] };
  const trace: Array<string> = [];
  const selections: Array<{ step: string } & SelectedModel> = [];
  let at: LineEnd = Option.getOrThrow(Array.findFirst(graph.lines, (line) => "event" in line.from)).to;
  let travelled: Travelled = [];
  let failedInARow = 0;
  for (let turn = 0; turn < 50 && "step" in at; turn++) {
    const name: string = at.step;
    const step = Option.getOrThrow(Record.get(runnableSteps, name));
    const granted = step.access.resources;
    const maybeModelChoice = Option.map(step.maybeModelGroup, (id): SelectedModel => {
      const maybeSelected = selectModel({
        group: pipe(Option.fromUndefinedOr(graph.modelGroups), Option.flatMap(Record.get(id)), Option.getOrThrow),
        resolve: ({ resource }) =>
          Option.some({
            ...MODEL_BINDING_DEFAULTS,
            icon: "",
            connector: `Fixture ${resource}`,
            available: granted.includes(resource) && !input.unavailable.includes(resource),
          }),
      });
      return Struct.pick(
        Option.getOrThrowWith(maybeSelected, () => new Error(`No eligible model for ${name}`)),
        ["resource", "model", "connector"],
      );
    });
    if (Option.isSome(maybeModelChoice)) selections.push({ step: name, ...maybeModelChoice.value });
    trace.push(name);
    input.beforeStep(name);
    const run = runStep({ workflow: input.workflow, organization, step: name, taskId: input.taskId, task, maybeModelChoice });
    if (Option.contains(input.maybeRunTwice, name)) await Effect.runPromise(run);
    const maybeRetries = Option.filter(step.maybeRetries, () => input.retried.includes(name));
    let outcome: StepDone;
    if (Option.isSome(maybeRetries)) {
      const exit = await Effect.runPromiseExit(run);
      failedInARow = Exit.isFailure(exit) ? failedInARow + 1 : 0;
      if (Exit.isSuccess(exit)) outcome = exit.value;
      else if (failedInARow < maybeRetries.value.limit) continue;
      else {
        // As the engine's `fail` leaves a step whose runs failed as often as its retries allow: a note no step wrote.
        const note = `${name} gave up after ${failedInARow} failed runs in a row; the last: ${Cause.pretty(exit.cause).slice(0, 500)}`;
        task = { ...task, notes: [...task.notes, { workflow: "commentAnswering", note, at: turn }] };
        outcome = { endState: maybeRetries.value.giveUp, maybeNote: Option.none(), fields: task.fields, files: task.files };
        failedInARow = 0;
      }
    } else outcome = await Effect.runPromise(run);
    const noteOf = (note: string): TaskNote => ({ workflow: "commentAnswering", step: name, note, at: turn });
    const next = Option.getOrThrowWith(
      lineOutOfStep({ graph, step: name, endState: outcome.endState, travelled }),
      () => new Error(`no line out of ${name} for ${outcome.endState}`),
    );
    const maybeLimitNote = Option.map(next.limitReached, (line) => `ended ${next.endState}: line ${line.id} reached its limit`);
    task = { fields: outcome.fields, files: outcome.files, notes: [...task.notes, ...Array.getSomes([outcome.maybeNote, maybeLimitNote]).map(noteOf)] };
    travelled = [...next.travelled];
    at = next.line.to;
  }
  if (!("end" in at)) throw new Error("the task never ended");
  return { end: at.end, trace, fields: task.fields, notes: task.notes, selections };
};
