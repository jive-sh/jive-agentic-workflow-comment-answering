import { Tasks, WorkflowComments } from "@jive-sh/workflow-platform"
import { Effect } from "effect"
import { ACKNOWLEDGEMENT, acknowledgementKey, AGENT } from "../rules"
import { RETRIES, step } from "./shared"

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
    const plan = task.fields.plan
    if (plan === null) return yield* Effect.fail("an approval reached Acknowledge with no plan")
    const comments = yield* WorkflowComments.WorkflowComments
    const read = yield* comments.get({ comment: plan })
    const posted = yield* comments.reply({ conversation: read.conversation, agent: AGENT, text: ACKNOWLEDGEMENT, key: acknowledgementKey(plan) })
    if (!posted.created) {
      const takers = yield* (yield* Tasks.Tasks).find({ where: { plan, acknowledgement: posted.comment }, limit: 10 })
      const other = takers.find((one) => one.taskId !== task.taskId)
      if (other !== undefined) return { endState: "alreadyApproved" as const, note: `the plan ${plan} was taken up by task ${other.taskId}` }
    }
    return { endState: "acknowledged" as const, fields: { acknowledgement: posted.comment }, note: `acknowledged the plan ${plan} with ${posted.comment}` }
  },
})
