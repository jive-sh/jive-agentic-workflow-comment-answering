import {
  AgentRunner,
  FileStore,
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
    readonly place = {
      workflow: "skillRefinement",
      version: { kind: "current" } as const,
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
    Layer.succeed(Resources.Resources, organization.jev),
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
          resources: {},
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

/** The settings of a run that most tests leave as they are. */
export const RUN_DEFAULTS = {
  /** The model resources no connector offers. Every other one a step declares is granted. */
  unavailable: [],
  /** A step whose code runs twice in a row, as a run whose report was lost is run again, to show it writes nothing twice. */
  maybeRunTwice: Option.none(),
  otherTasks: () => [],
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
  readonly fields: { readonly source: "workflow-diagram"; readonly comment: string; readonly event: "comment" | "reaction" };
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
