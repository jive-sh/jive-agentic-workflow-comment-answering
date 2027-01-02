import { lineIdOf, Tasks, Workflow } from "@jive-sh/workflow-platform";
import { Effect, Option, pipe } from "effect";
import { ACKNOWLEDGEMENT, acknowledgementKey, PLAN_EDITED, tellsOutcome } from "../rules";
import { commentSourceOf, SOURCE_EFFECTS, SOURCE_RESOURCES, SOURCE_SERVICES, type SourceFailure } from "../sources";
import type { ICommentSource } from "../sources/comment-source";
import type { CommentFields } from "../task";
import { RETRIES, step } from "./shared";

/**
 * Who takes an approved plan up: this task, with the acknowledgement it posted; nobody new, `because` the plan was taken
 * up already; or nobody, since the plan was edited after it was posted, as the acknowledgement this task posted says.
 */
export type TakenUp =
  | { readonly kind: "acknowledged"; readonly comment: string }
  | { readonly kind: "alreadyApproved"; readonly because: string }
  | { readonly kind: "planEdited"; readonly comment: string };

/** Where an approval ends when Acknowledge's runs failed as often as they may: before Work, whether or not it posted. */
const NOT_ACKNOWLEDGED = "notAcknowledged";

/**
 * The end states a task that holds a plan's key gives it up from: only `notAcknowledged`, which a task reaches only from
 * Acknowledge, so it never reached Work. A holder that ended anywhere else keeps the key: it ends `failed` also when
 * Report outcome gave up after Work carried the plan out, or half carried it out, so a plan is never carried out twice.
 */
const TAKE_OVER_FROM: ReadonlyArray<string> = [NOT_ACKNOWLEDGED];

/** The line an approval waits on in front of Acknowledge, the only line into it. */
const INTO_ACKNOWLEDGE = lineIdOf({ from: { step: "decide", endState: "approves" }, to: { step: "acknowledge" } });

/** Whether a task is in Acknowledge or waits in front of it, on its line or in its manual-entry queue. Pure. */
const isAtAcknowledge = (at: Tasks.TaskPlace): boolean =>
  ("step" in at && at.step === "acknowledge") || ("line" in at && at.line === INTO_ACKNOWLEDGE) || ("manual" in at && at.manual === "acknowledge");

/**
 * Claims the plan's key for this task (`Tasks.claimKey`), and says whether this task takes the plan up. The platform
 * gives a key to the first task that asks in one transaction, so of two approvals at once exactly one holds it, whether
 * or not `source` can post a reply only once.
 * - The task that holds it posts "🤖: Plan is approved, working on it..." under the same key, in the plan's conversation
 *   on `source`, once however often its run is tried again, and takes the plan up. It still holds the key when a run
 *   whose report was lost is tried again, and takes it over from a holder that ended `notAcknowledged`, whose post, if
 *   it made one, it finds and goes on with.
 * - An acknowledgement that was there before the claim and already says how the work ended was left by work done before
 *   the plan had a claim, under an earlier version or before the tasks were imported, so this task ends
 *   `alreadyApproved` and runs nothing. It reads that post through `source`. One that still says "working on it" was
 *   this task's own or a failed holder's, and the work goes on.
 * - Another approval ends `alreadyApproved` once the holder has left Acknowledge, posting nothing.
 * - While the holder is still in Acknowledge, or waits in front of it to be tried again, it may still fail without
 *   having told anyone, so this run fails and is tried again a minute later.
 * - A plan someone edited since the agent posted it is carried out by nobody: the holder posts under the same key that it
 *   was edited and nobody approved what it says now (`PLAN_EDITED`), where it posted nothing yet, and Report outcome
 *   makes the post say that in any case.
 */
export const acknowledgeOnce = function* (input: { readonly plan: string; readonly source: ICommentSource<SourceFailure> }) {
  const { plan, source } = input;
  const key = acknowledgementKey(plan);
  const claimed = yield* (yield* Tasks.Tasks).claimKey({ key, takeOverFrom: TAKE_OVER_FROM });
  if (claimed.kind === "heldByOther") {
    if (isAtAcknowledge(claimed.at))
      return yield* Effect.fail(`task ${claimed.taskId}, another approval of the plan ${plan}, holds it and is still acknowledging it; trying again`);
    return { kind: "alreadyApproved", because: `was taken up by task ${claimed.taskId}` } as const;
  }
  const read = yield* source.read({ comment: plan });
  const isEdited = read.comment.edited;
  const taken = (comment: string): TakenUp => (isEdited ? { kind: "planEdited", comment } : { kind: "acknowledged", comment });
  const posted = yield* source.reply({ conversation: read.conversation, text: isEdited ? PLAN_EDITED : ACKNOWLEDGEMENT, key });
  if (posted.created) return taken(posted.comment);
  const before = yield* source.read({ comment: posted.comment });
  if (tellsOutcome(before.comment.text) && before.comment.text.trim() !== PLAN_EDITED)
    return { kind: "alreadyApproved", because: `was carried out before it had a claim, as its acknowledgement ${posted.comment} says` } as const;
  return taken(posted.comment);
};

/** The plan an approval that reached Acknowledge approves, as Decide recorded it. */
export const approvedPlanOf = (task: { readonly fields: Pick<CommentFields, "plan"> }) =>
  Effect.fromOption(task.fields.plan, () => "an approval reached Acknowledge with no plan");

/**
 * Acknowledge's outcome once it knows who takes the plan up: the task that does records its acknowledgement in
 * `acknowledgement` and goes on to Work, and every other approval ends `alreadyApproved`; an edited plan ends
 * `planEdited`, with the post Report outcome makes say so as its acknowledgement and `workResult` saying why. Both
 * definitions' Acknowledge end with it; only the ten-step one finds a plan edited. Pure.
 */
export const acknowledgementOutcome = ({ plan, taken }: { readonly plan: string; readonly taken: TakenUp }) => {
  if (taken.kind === "alreadyApproved") return pipe(Workflow.outcome("alreadyApproved"), Workflow.withNote(`the plan ${plan} ${taken.because}`));
  if (taken.kind === "planEdited")
    return pipe(
      Workflow.outcome("planEdited"),
      Workflow.withFields({ acknowledgement: Option.some(taken.comment), workResult: Option.some("planEdited" as const) }),
      Workflow.withNote(`the plan ${plan} was edited after it was posted, so none of it is carried out`),
    );
  return pipe(
    Workflow.outcome("acknowledged"),
    Workflow.withFields({ acknowledgement: Option.some(taken.comment) }),
    Workflow.withNote(`acknowledged the plan ${plan} with ${taken.comment}`),
  );
};

/**
 * What Acknowledge ends a task in, with its plan's conversation on `source`: the task that holds the plan's key
 * (`acknowledgeOnce`) records the acknowledgement in `acknowledgement` and goes on to Work; every other approval of the
 * plan ends `alreadyApproved`, posting nothing.
 */
export const acknowledgeOn = function* (input: {
  readonly task: { readonly fields: Pick<CommentFields, "plan"> };
  readonly source: ICommentSource<SourceFailure>;
}) {
  const plan = yield* approvedPlanOf(input.task);
  return acknowledgementOutcome({ plan, taken: yield* acknowledgeOnce({ plan, source: input.source }) });
};

/**
 * ACKNOWLEDGE: acknowledges a newly approved plan once, in the plan's conversation on the task's own source
 * (`acknowledgeOn`). Its access lists its own workflow in `tasks.write`, which a claim needs.
 */
export const acknowledge = step.code({
  ...Workflow.STEP_DEFAULTS,
  maybeActivity: Option.some({
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Acknowledge approval",
    description: "Acknowledge a newly approved plan once.",
    maybeQuestion: Option.some("Has work already started?"),
    effects: [...SOURCE_EFFECTS.read, ...SOURCE_EFFECTS.reply],
  }),
  endStates: ["acknowledged", "alreadyApproved", "planEdited", NOT_ACKNOWLEDGED],
  access: {
    ...Workflow.NO_ACCESS,
    services: [...SOURCE_SERVICES],
    resources: [...SOURCE_RESOURCES],
    tasks: { read: [], write: ["commentAnswering"] },
  },
  maybeRetries: Option.some({ ...RETRIES, giveUp: NOT_ACKNOWLEDGED } as const),
  run: function* (task) {
    return yield* acknowledgeOn({ task, source: yield* commentSourceOf(task) });
  },
});
