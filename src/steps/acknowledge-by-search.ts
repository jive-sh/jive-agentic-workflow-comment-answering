import { Tasks } from "@jive-sh/workflow-platform";
import { Array, Effect, Option } from "effect";
import { ACKNOWLEDGEMENT, acknowledgementKey } from "../rules";
import type { SourceFailure } from "../sources";
import type { ICommentSource } from "../sources/comment-source";
import type { CommentFields } from "../task";
import { acknowledgementOutcome, approvedPlanOf } from "./acknowledge";

/** The most tasks one search for another approval of the same plan reads. */
const MOST_APPROVALS = 10;

/**
 * Posts "🤖: Plan is approved, working on it..." under the plan's acknowledgement key, in the plan's conversation on
 * `source`, and says whether this task takes the plan up, by searching for other approvals of it. Only the nine-step
 * definition (`withoutStyleJudge`) runs it: its Acknowledge keeps 0.4.0's grants, which read this workflow's tasks and
 * write none, and the platform refuses a claim of a key (`Tasks.claimKey`) to a step whose access doesn't list its own
 * workflow in `tasks.write`. Changing those grants changes the graph 0.4.0 published. The ten-step definition's
 * Acknowledge claims the plan's key instead (`acknowledgeOnce`).
 *
 * The source answers `created` to exactly one reply per key, so the task whose reply made the post takes the plan up.
 * When the post is already there, it is another approval's or this task's own, posted by a run whose report was lost:
 * - another task of this workflow that recorded it as its `acknowledgement` took the plan up, and this one is
 *   `alreadyApproved`;
 * - another approval of the plan still in Acknowledge, or waiting in front of it, may be the one that posted it and not
 *   have recorded it yet, so this run fails and is tried again, when that task has recorded it or left;
 * - with neither, no other task can have posted it, so it is this task's own and the work goes on.
 * Those still taking the plan up are read before those that took it: a task that records its acknowledgement between the
 * two reads leaves Acknowledge in the same write, so the second read finds it.
 */
export const acknowledgeOnceBySearch = function* (input: { readonly taskId: string; readonly plan: string; readonly source: ICommentSource<SourceFailure> }) {
  const { plan, source } = input;
  const read = yield* source.read({ comment: plan });
  const posted = yield* source.reply({ conversation: read.conversation, text: ACKNOWLEDGEMENT, key: acknowledgementKey(plan) });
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
  if (Option.isSome(maybeTaker)) return { kind: "alreadyApproved", because: `was taken up by task ${maybeTaker.value.taskId}` } as const;
  const maybePending = Array.head([...inAcknowledge, ...waiting]);
  if (Option.isSome(maybePending))
    return yield* Effect.fail(`task ${maybePending.value.taskId}, another approval of the plan ${plan}, may have acknowledged it first; trying again`);
  return { kind: "acknowledged", comment: posted.comment } as const;
};

/** The nine-step definition's Acknowledge, with its plan's conversation on `source` (`original-steps.ts`). */
export const acknowledgeBySearchOn = function* (input: {
  readonly task: { readonly taskId: string; readonly fields: Pick<CommentFields, "plan"> };
  readonly source: ICommentSource<SourceFailure>;
}) {
  const { task, source } = input;
  const plan = yield* approvedPlanOf(task);
  return acknowledgementOutcome({ plan, taken: yield* acknowledgeOnceBySearch({ taskId: task.taskId, plan, source }) });
};
