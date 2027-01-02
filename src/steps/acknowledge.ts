import { lineIdOf, Tasks, WorkflowComments, Workflow } from "@jive-sh/workflow-platform";
import { Effect, Option, pipe } from "effect";
import { ACKNOWLEDGEMENT, acknowledgementKey, AGENT, tellsOutcome } from "../rules";
import { RETRIES, step } from "./shared";

/**
 * Who takes an approved plan up: this task, with the acknowledgement it posted, or nobody new, `because` the plan was
 * taken up already.
 */
export type TakenUp = { readonly kind: "acknowledged"; readonly comment: string } | { readonly kind: "alreadyApproved"; readonly because: string };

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
 * gives a key to the first task that asks in one transaction, so of two approvals at once exactly one holds it.
 * - The task that holds it posts "🤖: Plan is approved, working on it..." under the same key, once however often its
 *   run is tried again, and takes the plan up. It still holds the key when a run whose report was lost is tried again,
 *   and takes it over from a holder that ended `notAcknowledged`, whose post, if it made one, it finds and goes on with.
 * - An acknowledgement that was there before the claim and already says how the work ended was left by work done before
 *   the plan had a claim, under an earlier version or before the tasks were imported, so this task ends
 *   `alreadyApproved` and runs nothing. One that still says "working on it" was this task's own or a failed holder's,
 *   and the work goes on.
 * - Another approval ends `alreadyApproved` once the holder has left Acknowledge, posting nothing.
 * - While the holder is still in Acknowledge, or waits in front of it to be tried again, it may still fail without
 *   having told anyone, so this run fails and is tried again a minute later.
 */
export const acknowledgeOnce = function* (input: { readonly plan: string }) {
  const { plan } = input;
  const key = acknowledgementKey(plan);
  const claimed = yield* (yield* Tasks.Tasks).claimKey({ key, takeOverFrom: TAKE_OVER_FROM });
  if (claimed.kind === "heldByOther") {
    if (isAtAcknowledge(claimed.at))
      return yield* Effect.fail(`task ${claimed.taskId}, another approval of the plan ${plan}, holds it and is still acknowledging it; trying again`);
    return { kind: "alreadyApproved", because: `was taken up by task ${claimed.taskId}` } as const;
  }
  const comments = yield* WorkflowComments.WorkflowComments;
  const read = yield* comments.get({ comment: plan });
  const posted = yield* comments.reply({ conversation: read.conversation, agent: AGENT, text: ACKNOWLEDGEMENT, key });
  if (posted.created) return { kind: "acknowledged", comment: posted.comment } as const;
  const before = yield* comments.get({ comment: posted.comment });
  if (tellsOutcome(before.comment.text))
    return { kind: "alreadyApproved", because: `was carried out before it had a claim, as its acknowledgement ${posted.comment} says` } as const;
  return { kind: "acknowledged", comment: posted.comment } as const;
};

/** The plan an approval that reached Acknowledge approves, as Decide recorded it. */
export const approvedPlanOf = (task: { readonly fields: { readonly plan: Option.Option<string> } }) =>
  Effect.fromOption(task.fields.plan, () => "an approval reached Acknowledge with no plan");

/**
 * Acknowledge's outcome once it knows who takes the plan up: the task that does records its acknowledgement in
 * `acknowledgement` and goes on to Work, and every other approval ends `alreadyApproved`. Both definitions' Acknowledge
 * end with it. Pure.
 */
export const acknowledgementOutcome = ({ plan, taken }: { readonly plan: string; readonly taken: TakenUp }) => {
  if (taken.kind === "alreadyApproved") return pipe(Workflow.outcome("alreadyApproved"), Workflow.withNote(`the plan ${plan} ${taken.because}`));
  return pipe(
    Workflow.outcome("acknowledged"),
    Workflow.withFields({ acknowledgement: Option.some(taken.comment) }),
    Workflow.withNote(`acknowledged the plan ${plan} with ${taken.comment}`),
  );
};

/**
 * ACKNOWLEDGE: acknowledges a newly approved plan once (`acknowledgeOnce`). The task that holds the plan's key records
 * the acknowledgement in `acknowledgement` and goes on to Work; every other approval of the plan ends `alreadyApproved`,
 * posting nothing. Its access lists its own workflow in `tasks.write`, which a claim needs.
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
  endStates: ["acknowledged", "alreadyApproved", NOT_ACKNOWLEDGED],
  access: { ...Workflow.NO_ACCESS, services: [WorkflowComments.WorkflowComments], tasks: { read: [], write: ["commentAnswering"] } },
  maybeRetries: Option.some({ ...RETRIES, giveUp: NOT_ACKNOWLEDGED } as const),
  run: function* (task) {
    const plan = yield* approvedPlanOf(task);
    return acknowledgementOutcome({ plan, taken: yield* acknowledgeOnce({ plan }) });
  },
});
