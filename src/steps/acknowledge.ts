import { Tasks, WorkflowComments, Workflow } from "@jive-sh/workflow-platform";
import { Array, Effect, Option, pipe } from "effect";
import { ACKNOWLEDGEMENT, acknowledgementKey, AGENT } from "../rules";
import { RETRIES, step } from "./shared";

/**
 * ACKNOWLEDGE: posts "🤖: Plan is approved, working on it..." under the plan's acknowledgement key, once per plan however
 * many approvals it gets. When that post is already there, it is either this task's own, posted by a run whose report
 * was lost, or another approval's: a task of this workflow that recorded it as its `acknowledgement` took the plan up,
 * and this one ends `alreadyApproved`.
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
    const comments = yield* WorkflowComments.WorkflowComments;
    const read = yield* comments.get({ comment: plan });
    const posted = yield* comments.reply({ conversation: read.conversation, agent: AGENT, text: ACKNOWLEDGEMENT, key: acknowledgementKey(plan) });
    if (!posted.created) {
      const takers = yield* (yield* Tasks.Tasks).find({
        ...Tasks.FIND_DEFAULTS,
        maybeWhere: Option.some({ plan, acknowledgement: posted.comment }),
        limit: 10,
      });
      const maybeOther = Array.findFirst(takers, (one) => one.taskId !== task.taskId);
      if (Option.isSome(maybeOther))
        return pipe(Workflow.outcome("alreadyApproved"), Workflow.withNote(`the plan ${plan} was taken up by task ${maybeOther.value.taskId}`));
    }
    return pipe(
      Workflow.outcome("acknowledged"),
      Workflow.withFields({ acknowledgement: Option.some(posted.comment) }),
      Workflow.withNote(`acknowledged the plan ${plan} with ${posted.comment}`),
    );
  },
});
