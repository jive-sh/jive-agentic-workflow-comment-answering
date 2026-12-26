import { Tasks, WorkflowComments } from "@jive-sh/workflow-platform";
import { Array, Effect, Option } from "effect";
import { ACKNOWLEDGEMENT, acknowledgementKey, AGENT } from "../rules";
import { RETRIES, step } from "./shared";

/**
 * ACKNOWLEDGE: posts "🤖: Plan is approved, working on it..." under the plan's acknowledgement key, once per plan however
 * many approvals it gets. When that post is already there, it is either this task's own, posted by a run whose report
 * was lost, or another approval's: a task of this workflow that recorded it as its `acknowledgement` took the plan up,
 * and this one ends `alreadyApproved`.
 */
export const acknowledge = step.code({
  activity: {
    title: "Acknowledge approval",
    description: "Acknowledge a newly approved plan once.",
    question: "Has work already started?",
    effects: [
      { op: "action", resource: "workflow-diagram", name: "get" },
      { op: "action", resource: "workflow-diagram", name: "reply" },
    ],
  },
  endStates: ["acknowledged", "alreadyApproved", "failed"],
  access: { services: [WorkflowComments.WorkflowComments], tasks: { read: ["commentAnswering"], write: [] } },
  retries: RETRIES,
  run: function* (task) {
    const plan = yield* Effect.fromOption(task.fields.plan, () => "an approval reached Acknowledge with no plan");
    const comments = yield* WorkflowComments.WorkflowComments;
    const read = yield* comments.get({ comment: plan });
    const posted = yield* comments.reply({ conversation: read.conversation, agent: AGENT, text: ACKNOWLEDGEMENT, key: acknowledgementKey(plan) });
    if (!posted.created) {
      const takers = yield* (yield* Tasks.Tasks).find({ where: { plan, acknowledgement: posted.comment }, limit: 10 });
      const maybeOther = Array.findFirst(takers, (one) => one.taskId !== task.taskId);
      if (Option.isSome(maybeOther)) return { endState: "alreadyApproved" as const, note: `the plan ${plan} was taken up by task ${maybeOther.value.taskId}` };
    }
    return {
      endState: "acknowledged" as const,
      fields: { acknowledgement: Option.some(posted.comment) },
      note: `acknowledged the plan ${plan} with ${posted.comment}`,
    };
  },
});
