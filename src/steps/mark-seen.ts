import { WorkflowComments } from "@jive-sh/workflow-platform"
import { AGENT, SEEN } from "../rules"
import { RETRIES, step } from "./shared"

/** MARK SEEN: puts the agent's 👀 on the comment, which Post reply takes off once the reply is posted. */
export const markSeen = step.code({
  endStates: ["seen", "failed"],
  access: { services: [WorkflowComments.WorkflowComments] },
  retries: RETRIES,
  run: function* (task) {
    const comments = yield* WorkflowComments.WorkflowComments
    yield* comments.react({ comment: task.fields.comment, agent: AGENT, emoji: SEEN, on: true })
    return { endState: "seen" as const }
  },
})
