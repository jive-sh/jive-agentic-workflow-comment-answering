import { AgentRunner, FileStore, type RunnableStep, Tasks, Workflow, WorkflowComments } from "@jive-sh/workflow-platform";
import { Context, Effect, Option, pipe, Record, Schema } from "effect";
import * as Original from "workflow-platform-v1";
import { commentAnswering as original } from "./generated/v04/generated/workflows";
import { workflowDiagramSource } from "./sources/workflow-diagram";
import { acknowledgeBySearchOn } from "./steps/acknowledge-by-search";
import { checkWork } from "./steps/check-work";
import { decideOn } from "./steps/decide";
import { type CommentFields, commentTask } from "./task";

type Fields = typeof original.task.fields.Type;
type OriginalStep = (typeof original.runnableSteps)[string];
type Services = AgentRunner.AgentRunner | FileStore.FileStore | Tasks.Tasks | WorkflowComments.WorkflowComments;

/**
 * A task's place as the code of 0.4.0 reads it. Version 1 of the platform has no manual-entry queue (7.3.0), where a task
 * moved to a step by hand waits in front of it, so such a task is on the queue the platform names `manual:<step>`, as if
 * on a line. 0.4.0 reads only a found task's id, so every task it found before it still finds.
 */
const placeBefore = (at: Tasks.TaskPlace): Original.Tasks.TaskPlace => ("manual" in at ? { line: `manual:${at.manual}` } : at);

/**
 * The services a worker of today gives a run, as the code of 0.4.0 calls them. A run is given only what its step declares:
 * one it doesn't is looked for only when the step calls it, and fails the run then.
 */
const asCalledBefore = (given: Context.Context<Services>) =>
  pipe(
    Context.make(Original.FileStore.FileStore, {
      write: (file) => Context.get(given, FileStore.FileStore).write(file),
      read: (file) => Context.get(given, FileStore.FileStore).read(file),
    }),
    Context.add(Original.WorkflowComments.WorkflowComments, {
      get: (asked) => Context.get(given, WorkflowComments.WorkflowComments).get(asked),
      react: (asked) => Context.get(given, WorkflowComments.WorkflowComments).react(asked),
      reply: (asked) => Context.get(given, WorkflowComments.WorkflowComments).reply(asked),
      edit: (asked) => Context.get(given, WorkflowComments.WorkflowComments).edit(asked),
    }),
    Context.add(Original.AgentRunner.AgentRunner, {
      run: (asked) =>
        Context.get(given, AgentRunner.AgentRunner).run({
          prompt: asked.prompt,
          files: asked.files,
          tools: Option.getOrElse(Option.fromUndefinedOr(asked.tools), () => AgentRunner.RUN_DEFAULTS.tools),
          maybeInstructions: Option.fromUndefinedOr(asked.instructions),
          maybeCached: Option.fromUndefinedOr(asked.cached),
        }),
    }),
    Context.add(Original.Tasks.Tasks, {
      *find(asked) {
        const found = yield* Context.get(given, Tasks.Tasks).find({
          maybeWorkflow: Option.fromUndefinedOr(asked.workflow),
          maybeWhere: Option.fromUndefinedOr(asked.where),
          maybeAt: Option.fromUndefinedOr(asked.at),
          limit: asked.limit,
        });
        return found.map((task) => ({ ...task, at: placeBefore(task.at) }));
      },
    }),
  );

/**
 * A step of 0.4.0, built with version 1 of the platform, as a worker of today runs one: the same code, end states,
 * grants and retries. Without this the worker refuses it, since it can't read what such a step says.
 */
const asStepOfToday = (step: OriginalStep): RunnableStep<Fields, string, Services> => ({
  kind: step.kind,
  endStates: step.endStates,
  access: {
    ...Workflow.NO_ACCESS,
    services: step.access.services,
    ...Option.match(Option.fromUndefinedOr(step.access.tasks), { onNone: () => ({}), onSome: (tasks) => ({ tasks }) }),
  },
  maybeRetries: Option.fromUndefinedOr(step.retries),
  outcomeLabels: new Map(),
  maybeActivity: Option.none(),
  maybeModelGroup: Option.none(),
  maybeMachine: Option.none(),
  maybeInputsSettledBy: Option.none(),
  maybeSyncs: Option.none(),
  maybeRetention: Option.none(),
  maybeAffinityBranch: Option.none(),
  run: function* ({ taskId, fields, files, notes, lastFingerprint }) {
    const given = yield* Effect.context<Services>();
    const said = yield* pipe(
      Effect.gen(() => step.run({ taskId, fields, files, notes, lastFingerprint })),
      Effect.provideContext(asCalledBefore(given)),
    );
    return {
      ...Workflow.outcome(said.endState),
      maybeFields: Option.fromUndefinedOr(said.fields),
      files: Option.getOrElse(Option.fromUndefinedOr(said.files), () => []),
      maybeNote: Option.fromUndefinedOr(said.note),
    };
  },
});

/** Today's step of a name whose rules 0.4.0's step lacks. */
type TodaysStep = Pick<RunnableStep<CommentFields, string, Services>, "run">;

/** A task's fields as stored, by name. */
const StoredFields = Schema.Record(Schema.String, Schema.Unknown);

/**
 * 0.4.0's step running today's code for it: 0.4.0's end states, grants and retries stay, so the graph 0.4.0 published and
 * the tasks it stored stay as they are. A task of 0.4.0 stores each field as today's does, null while it is empty, so its
 * fields are read with today's task schema, and the fields today's step changes are stored back the same way.
 */
const withTodaysRun = (before: OriginalStep, today: TodaysStep): RunnableStep<Fields, string, Services> => ({
  ...asStepOfToday(before),
  run: function* (input) {
    const fields = yield* Schema.decodeUnknownEffect(commentTask.fields)(input.fields);
    const done = yield* today.run({ ...input, fields });
    const maybeFields = yield* Option.match(done.maybeFields, {
      onNone: () => Effect.succeed(Option.none()),
      onSome: (changed) =>
        pipe(
          Schema.encodeUnknownEffect(commentTask.fields)({ ...fields, ...changed }),
          Effect.flatMap(Schema.decodeUnknownEffect(StoredFields)),
          Effect.map((stored) => Option.some(Object.fromEntries(Object.entries(stored).filter(([name]) => Record.has(changed, name))))),
        ),
    });
    return { ...Workflow.outcome(done.endState), maybeFields, files: done.files, maybeNote: done.maybeNote };
  },
});

/**
 * The steps whose rules changed since 0.4.0, which run today's code: the approval rule, one acknowledgement per plan when
 * approvals overlap, and a link with a host (comment-answering#7). 0.4.0 takes tasks from diagram comments only
 * (`withoutStyleJudge`), so Decide and Acknowledge read and write through the diagram comments' source, which needs
 * only the `WorkflowComments` 0.4.0's steps are given, never a provider's resource. Acknowledge finds the other
 * approvals by searching for them (`acknowledgeOnceBySearch`), since 0.4.0's grants, which this definition keeps, let it
 * claim no key.
 */
const TODAYS: Readonly<Record<string, TodaysStep>> = {
  decide: {
    run: function* (task) {
      return yield* decideOn({ task, source: workflowDiagramSource(yield* WorkflowComments.WorkflowComments) });
    },
  },
  acknowledge: {
    run: function* (task) {
      return yield* acknowledgeBySearchOn({ task, source: workflowDiagramSource(yield* WorkflowComments.WorkflowComments) });
    },
  },
  checkWork,
};

/** The steps of 0.4.0, by name, for a worker of today. */
export const originalSteps = Record.map(original.runnableSteps, (step, name) =>
  Option.match(Record.get(TODAYS, name), { onNone: () => asStepOfToday(step), onSome: (today) => withTodaysRun(step, today) }),
);
