import { WorkflowComments, Workflow } from "@jive-sh/workflow-platform";
import { Option, pipe } from "effect";
import { decide as decideComment } from "../rules";
import { RETRIES, step } from "./shared";

/**
 * DECIDE: reads the comment and its conversation from its source and says what it asks, by the approval rule of `decide`
 * in `rules.ts`: an answer from the agent, nothing (an agent's own post, or a reaction that approves no plan), or approval
 * of a plan, which it records in `plan`. A plan already taken up is approved again here, and Acknowledge ends the task
 * `alreadyApproved`.
 */
export const decide = step.code({
  ...Workflow.STEP_DEFAULTS,
  maybeActivity: Option.some({
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Route the comment",
    description: "Read the conversation and check whether the comment requests a reply or approves a plan.",
    maybeQuestion: Option.some("What needs a response?"),
    effects: [{ op: "action", resource: "workflow-diagram", name: "get" }],
  }),
  endStates: ["forAgent", "notForAgent", "approves", "failed"],
  access: { ...Workflow.NO_ACCESS, services: [WorkflowComments.WorkflowComments] },
  maybeRetries: Option.some(RETRIES),
  run: function* (task) {
    const comments = yield* WorkflowComments.WorkflowComments;
    const read = yield* comments.get({ comment: task.fields.comment });
    const decision = decideComment({ event: task.fields.event, comment: read.comment, comments: read.comments });
    switch (decision.kind) {
      case "forAgent":
        return Workflow.outcome("forAgent");
      case "notForAgent":
        return pipe(Workflow.outcome("notForAgent"), Workflow.withNote(`not for the agent: ${decision.why}`));
      case "approves":
        return pipe(
          Workflow.outcome("approves"),
          Workflow.withFields({ plan: Option.some(decision.plan) }),
          Workflow.withNote(`approves the plan ${decision.plan}`),
        );
    }
  },
});
