import { Option } from "effect";
import { WorkflowComments, Workflow } from "@jive-sh/workflow-platform";
import { AGENT, SEEN } from "../rules";
import { RETRIES, step } from "./shared";

/** MARK SEEN: puts the agent's 👀 on the comment, which Post reply takes off once the reply is posted. */
export const markSeen = step.code({
  ...Workflow.STEP_DEFAULTS,
  maybeActivity: Option.some({
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Mark seen",
    description: "React to the comment while the reply is in progress.",
    maybeQuestion: Option.some("Was the reaction saved?"),
    effects: [{ op: "action", resource: "workflow-diagram", name: "react" }],
  }),
  endStates: ["seen", "failed"],
  access: { ...Workflow.NO_ACCESS, services: [WorkflowComments.WorkflowComments] },
  maybeRetries: Option.some(RETRIES),
  run: function* (task) {
    const comments = yield* WorkflowComments.WorkflowComments;
    yield* comments.react({ comment: task.fields.comment, agent: AGENT, emoji: SEEN, on: true });
    return Workflow.outcome("seen");
  },
});
