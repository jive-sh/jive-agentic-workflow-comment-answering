import { type BoundResource, Resources } from "@jive-sh/workflow-platform";
import { Array, Effect, Option, pipe } from "effect";
import { type CommentPost, documentClient } from "jive-resource-provider-document/client/index.ts";
import { AGENT, SEEN_REPLY } from "../rules";
import { CommentElsewhere, CommentSourceFailed, type ICommentSource, type SourceAuthor, type SourceComment } from "./comment-source";

/**
 * The name a task gives this source: the document the workflow declares, whose comments the agent answers. The
 * organization binds it to one document.
 */
export const DOCUMENT_SOURCE = "document";

/** Who a person is, to the rules and the agent, where the document shows no name for them. */
const NAMELESS = "a person the document shows no name for";

const AGENT_AUTHOR: SourceAuthor = { kind: "agent", agent: AGENT };

/** A conversation of the bound document: its id, and the id of the comment that starts it. */
interface ConversationAt {
  readonly document: string;
  readonly conversation: string;
}

/** A comment's conversation id, which is also the id of the comment that starts it: `<document>/<comment>`. Pure. */
export const conversationRef = (at: ConversationAt): string => `${at.document}/${at.conversation}`;

/** A reply's id, as tasks hold it: `<document>/<comment>/<reply>`, where `<comment>` starts its conversation. Pure. */
export const replyRef = (at: ConversationAt & { readonly reply: string }): string => `${conversationRef(at)}/${at.reply}`;

/** The document's id, as the provider allows one, then the host's ids of the comment and of a reply, in the letters they are made of. */
const REF = /^([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,256})(?:\/([A-Za-z0-9_-]{1,256}))?$/;

/** A conversation, comment or reply id this source wrote, read back; none for any other text. Pure. */
export const parseRef = (ref: string): Option.Option<ConversationAt & { readonly maybeReply: Option.Option<string> }> =>
  Option.flatMap(Option.fromNullOr(REF.exec(ref)), (match) =>
    Option.map(Option.all({ document: Array.get(match, 1), conversation: Array.get(match, 2) }), (at) => ({
      ...at,
      maybeReply: Option.fromUndefinedOr(match[3]),
    })),
  );

const SEEN_KEY = "seen:";

/** The key the agent's seen mark on a comment is posted under, one per comment it took. Pure. */
export const seenKey = (comment: string): string => `${SEEN_KEY}${comment}`;

/** Whether a post is the agent's: posted under a key, by the connected account, whatever the provider reads from anyone else's. Pure. */
const isAgents = (post: CommentPost): boolean => post.author.byConnection && Option.isSome(post.maybeKey);

/** Whether a post is one of the agent's seen marks: posted under a seen key, which only the agent posts under. Pure. */
const isSeenMark = (post: CommentPost): boolean => isAgents(post) && Option.exists(post.maybeKey, (key) => key.startsWith(SEEN_KEY));

/**
 * The comments of the one document the workflow's `document` resource is bound to, through the document provider. Every
 * person's comment is for the agent, and a person's reply of "yes" after the agent's plan approves it. The document has
 * no reactions, so the agent's seen mark is a reply of exactly "...", posted under its own key and taken off once the
 * agent replied. The agent's posts are the ones the connected account posted under a key: the connected account may be
 * a person's own, and what that person types is theirs, however the document names its author. A resolved or deleted comment, and an id of
 * another document, is no comment of this workflow's, whatever its text says.
 */
export const documentSource = (input: { readonly calls: Resources.IResources; readonly bound: BoundResource }): ICommentSource<CommentSourceFailed> => {
  const documents = documentClient({ resource: DOCUMENT_SOURCE });
  const failed = (call: string) => Effect.mapError((cause: unknown) => new CommentSourceFailed({ call, cause }));
  /** A call on the bound document, through the run's resources, failing as the source does. */
  const reached =
    (call: string) =>
    <A, E>(effect: Effect.Effect<A, E, Resources.Resources>): Effect.Effect<A, CommentSourceFailed> =>
      pipe(effect, Effect.provideService(Resources.Resources, input.calls), failed(call));
  /** The conversation an id names, only on the bound document. */
  const located = (ref: string) =>
    Effect.fromOption(
      Option.filter(parseRef(ref), (at) => at.document === input.bound.instance),
      () => new CommentElsewhere({ comment: ref, why: `it is not on the document ${input.bound.instance}` }),
    );
  /**
   * Who may ask the agent and approve its plans in the document: everyone who can comment on it, whose comments all reach
   * Answer and Work as the asker's own. Whether that stays the rule waits on a decision (anyone who can comment on a
   * document can approve the agent's work); a narrower one is this function alone.
   */
  const mayAskOrApprove = function* (): Effect.fn.Return<boolean, CommentSourceFailed> {
    return true;
  };
  /** The comment's conversation as the document holds it now, or why there is none: the comment or the document is gone. */
  const threadOf = (at: ConversationAt) =>
    pipe(
      documents.readComment({ comment: at.conversation }),
      Effect.map((thread) => ({ kind: "found" as const, thread })),
      Effect.catchTag("NoComment", () => Effect.succeed({ kind: "gone" as const, why: "it was deleted" })),
      Effect.catchTag("DocumentMissing", () =>
        Effect.succeed({ kind: "gone" as const, why: `the document ${input.bound.instance} is gone, or its account can't see it` }),
      ),
      reached("readComment"),
    );
  return {
    rules: { needsTag: false, approvesByYes: true, approvesByThumbsUp: false },
    showsErrors: false,
    words: {
      on: "a document",
      orientation: "Each comment is anchored to some of the document's text, or to the whole document, and its replies are one conversation.",
      given: "the document's text",
      naming: "",
      approval: 'A person approves it by replying "yes".',
    },
    *read({ comment }) {
      const at = yield* located(comment);
      const found = yield* threadOf(at);
      if (found.kind === "gone") return yield* Effect.fail(new CommentElsewhere({ comment, why: found.why }));
      const { thread } = found;
      if (thread.resolved) return yield* Effect.fail(new CommentElsewhere({ comment, why: "its conversation was resolved" }));
      const conversation = conversationRef(at);
      const asSource = (post: CommentPost, id: string): SourceComment => ({
        id,
        // Only what was posted under a key is the agent's: the connected person's own words are written by the same account.
        author: isAgents(post) ? AGENT_AUTHOR : { kind: "person", account: Option.getOrElse(post.author.maybeName, () => NAMELESS) },
        text: post.text,
        edited: post.updatedAt > post.createdAt,
        reactions: [],
      });
      const posts = [{ post: thread.comment, id: conversation }, ...thread.replies.map((reply) => ({ post: reply, id: replyRef({ ...at, reply: reply.id }) }))];
      // The agent's seen marks say only that it is working, so the steps never read them as a post of the conversation: a
      // "yes" while one shows still follows the plan. A task about a mark itself still finds it, and ends as the agent's post.
      const comments = posts.filter(({ post }) => !isSeenMark(post)).map(({ post, id }) => asSource(post, id));
      const maybeFound = Option.map(
        Array.findFirst(posts, (one) => one.id === comment),
        ({ post, id }) => asSource(post, id),
      );
      if (Option.isNone(maybeFound)) return yield* Effect.fail(new CommentElsewhere({ comment, why: "the reply was deleted" }));
      return {
        place: {
          description: `the document ${input.bound.instance}`,
          link: thread.url,
          context: {
            text: Option.match(thread.maybeQuoted, {
              onNone: () => "The comment is on the whole document, not on any of its text.",
              onSome: (quoted) => `The document's text the comment is on:\n${quoted}`,
            }),
            name: "the document's text the comment is on",
            // Only those who may edit the document write its text, and whoever may edit it may ask under any rule of who may.
            byOwners: true,
          },
        },
        conversation,
        comment: maybeFound.value,
        comments,
      };
    },
    *markSeen({ comment, on }) {
      const at = yield* pipe(located(comment), failed("markSeen"));
      const key = seenKey(comment);
      if (on) {
        yield* pipe(documents.replyToComment({ comment: at.conversation, key, text: SEEN_REPLY }), reached("replyToComment"));
        return;
      }
      // The mark is found by its key, so taking it off again, once it is gone, changes nothing.
      const found = yield* threadOf(at);
      if (found.kind === "gone") return;
      const maybeMark = Array.findFirst(found.thread.replies, (reply) => Option.contains(reply.maybeKey, key));
      if (Option.isNone(maybeMark)) return;
      yield* pipe(
        documents.removeReply({ comment: at.conversation, reply: maybeMark.value.id }),
        Effect.catchTag("NoReply", () => Effect.void),
        reached("removeReply"),
      );
    },
    *reply({ conversation, text, key }) {
      const at = yield* pipe(located(conversation), failed("replyToComment"));
      const posted = yield* pipe(documents.replyToComment({ comment: at.conversation, key, text }), reached("replyToComment"));
      return { comment: replyRef({ ...at, reply: posted.reply }), created: posted._tag === "Posted" };
    },
    *edit({ comment, text }) {
      const at = yield* pipe(located(comment), failed("editReply"));
      const reply = yield* Effect.fromOption(
        at.maybeReply,
        () => new CommentSourceFailed({ call: "editReply", cause: `${comment} starts a conversation, and the agent only edits its replies` }),
      );
      yield* pipe(documents.editReply({ comment: at.conversation, reply, text }), reached("editReply"));
    },
    mayAsk: mayAskOrApprove,
    mayApprove: mayAskOrApprove,
  };
};
