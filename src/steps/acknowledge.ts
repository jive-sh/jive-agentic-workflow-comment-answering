import { Tasks, WorkflowComments, Workflow } from "@jive-sh/workflow-platform";
import { Array, Effect, Option, pipe } from "effect";
import { ACKNOWLEDGEMENT, acknowledgementKey, AGENT } from "../rules";
import { RETRIES, step } from "./shared";

/** The most tasks one search for another approval of the same plan reads. */
const MOST_APPROVALS = 10;

/**
 * Posts "🤖: Plan is approved, working on it..." under the plan's acknowledgement key, once per plan however many
 * approvals it gets, and says whether this task takes the plan up. The server answers `created` to exactly one reply per
 * key, so the task whose reply made the post takes it up. When the post is already there, it is another approval's or this
 * task's own, posted by a run whose report was lost:
 * - another task of this workflow that recorded it as its `acknowledgement` took the plan up, and this one is
 *   `alreadyApproved`;
 * - another approval of the plan still in Acknowledge, or waiting in front of it, may be the one that posted it and not
 *   have recorded it yet, so this run fails and is tried again, when that task has recorded it or left;
 * - with neither, no other task can have posted it, so it is this task's own and the work goes on.
 * Those still taking the plan up are read before those that took it: a task that records its acknowledgement between the
 * two reads leaves Acknowledge in the same write, so the second read finds it.
 */
export const acknowledgeOnce = function* (input: { readonly taskId: string; readonly plan: string }) {
  const { plan } = input;
  const comments = yield* WorkflowComments.WorkflowComments;
  const read = yield* comments.get({ comment: plan });
  const posted = yield* comments.reply({ conversation: read.conversation, agent: AGENT, text: ACKNOWLEDGEMENT, key: acknowledgementKey(plan) });
  if (posted.created) return { kind: "acknowledged", comment: posted.comment } as const;
  const tasks = yield* Tasks.Tasks;
  const others = function* (query: { readonly where: Readonly<Record<string, string>>; readonly maybeAt: Option.Option<Tasks.TasksAt> }) {
    const found = yield* tasks.find({ ...Tasks.FIND_DEFAULTS, maybeWhere: Option.some(query.where), maybeAt: query.maybeAt, limit: MOST_APPROVALS });
    return found.filter((one) => one.taskId !== input.taskId);
  };
  const inAcknowledge = yield* others({ where: { plan }, maybeAt: Option.some({ step: "acknowledge" }) });
  const waiting = yield* others({ where: { plan }, maybeAt: Option.some({ inFrontOf: "acknowledge" }) });
  const takers = yield* others({ where: { plan, acknowledgement: posted.comment }, maybeAt: Option.none() });
  const maybeTaker = Array.head(takers);
  if (Option.isSome(maybeTaker)) return { kind: "alreadyApproved", taker: maybeTaker.value.taskId } as const;
  const maybePending = Array.head([...inAcknowledge, ...waiting]);
  if (Option.isSome(maybePending))
    return yield* Effect.fail(`task ${maybePending.value.taskId}, another approval of the plan ${plan}, may have acknowledged it first; trying again`);
  return { kind: "acknowledged", comment: posted.comment } as const;
};

/**
 * ACKNOWLEDGE: acknowledges a newly approved plan once (`acknowledgeOnce`). The task that takes the plan up records the
 * acknowledgement in `acknowledgement` and goes on to Work; every other approval of the plan ends `alreadyApproved`,
 * posting nothing more.
 */
export const acknowledge = step.code({
  ...Workflow.STEP_DEFAULTS,
  maybeActivity: Option.some({
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Acknowledge approval",
    description: "Acknowledge a newly approved plan once.",
    maybeQuestion: Option.some("Has work already started?"),
    effects: [
      { op: "action", resource: "workflow-diagram", name: "get" },
      { op: "action", resource: "workflow-diagram", name: "reply" },
    ],
  }),
  endStates: ["acknowledged", "alreadyApproved", "failed"],
  access: { ...Workflow.NO_ACCESS, services: [WorkflowComments.WorkflowComments], tasks: { read: ["commentAnswering"], write: [] } },
  maybeRetries: Option.some(RETRIES),
  run: function* (task) {
    const plan = yield* Effect.fromOption(task.fields.plan, () => "an approval reached Acknowledge with no plan");
    const taken = yield* acknowledgeOnce({ taskId: task.taskId, plan });
    if (taken.kind === "alreadyApproved")
      return pipe(Workflow.outcome("alreadyApproved"), Workflow.withNote(`the plan ${plan} was taken up by task ${taken.taker}`));
    return pipe(
      Workflow.outcome("acknowledged"),
      Workflow.withFields({ acknowledgement: Option.some(taken.comment) }),
      Workflow.withNote(`acknowledged the plan ${plan} with ${taken.comment}`),
    );
  },
});
