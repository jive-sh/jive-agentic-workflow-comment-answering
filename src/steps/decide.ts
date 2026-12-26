import { WorkflowComments } from "@jive-sh/workflow-platform"
import { Option } from "effect"
import { decide as decideComment } from "../rules"
import { RETRIES, step } from "./shared"

/**
 * DECIDE: reads the comment and its conversation from its source and says what it asks: an answer from the agent, nothing
 * (an agent's own post, a reaction that approves nothing, or approval of a plan already taken up), or approval of a plan,
 * which it records in `plan`.
 */
export const decide = step.code({
  activity: {
    title: "Route the comment",
    description: "Read the conversation and check whether the comment requests a reply or approves a plan.",
    question: "What needs a response?",
    effects: [
      { op: "action", resource: "workflow-diagram", name: "get" },
    ],
  },
  endStates: ["forAgent", "notForAgent", "approves", "failed"],
  access: { services: [WorkflowComments.WorkflowComments] },
  retries: RETRIES,
  run: function* (task) {
    const comments = yield* WorkflowComments.WorkflowComments
    const read = yield* comments.get({ comment: task.fields.comment })
    const decision = decideComment({ event: task.fields.event, comment: read.comment, comments: read.comments })
    switch (decision.kind) {
      case "forAgent":
        return { endState: "forAgent" as const }
      case "notForAgent":
        return { endState: "notForAgent" as const, note: `not for the agent: ${decision.why}` }
      case "approves":
        return { endState: "approves" as const, fields: { plan: Option.some(decision.plan) }, note: `approves the plan ${decision.plan}` }
    }
  },
})
