import { Option } from "effect";
import { Workflow } from "@jive-sh/workflow-platform";
import { commentSourceOf, SOURCE_EFFECTS, SOURCE_RESOURCES, SOURCE_SERVICES } from "../sources";
import { RETRIES, step } from "./shared";

/** MARK SEEN: shows on the comment that the agent took it (👀 where the source has reactions), which Post reply takes off once the reply is posted. */
export const markSeen = step.code({
  ...Workflow.STEP_DEFAULTS,
  maybeActivity: Option.some({
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Mark seen",
    description: "React to the comment while the reply is in progress.",
    maybeQuestion: Option.some("Was the reaction saved?"),
    effects: [...SOURCE_EFFECTS.markSeen],
  }),
  endStates: ["seen", "failed"],
  access: { ...Workflow.NO_ACCESS, services: [...SOURCE_SERVICES], resources: [...SOURCE_RESOURCES] },
  maybeRetries: Option.some(RETRIES),
  run: function* (task) {
    const source = yield* commentSourceOf(task);
    yield* source.markSeen({ comment: task.fields.comment, on: true });
    return Workflow.outcome("seen");
  },
});
