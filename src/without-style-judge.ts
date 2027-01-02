import { type LineStart, sameStart, type Workflow, type WorkflowGraph } from "@jive-sh/workflow-platform";
import { Array, Option, pipe } from "effect";
import { commentAnswering as original } from "./generated/v04/generated/workflows";
import { originalSteps } from "./original-steps";
import { WORKFLOW_DIAGRAM } from "./sources/workflow-diagram";

/**
 * Where 0.4.0's tasks come from: comments and reactions on a workflow's diagram, which the organization's server makes
 * tasks of. The current diagram's start event names a git host's pull request events instead, which 0.4.0's steps can't
 * read, so 0.4.0's start event keeps the source the diagram gave it before.
 */
const DIAGRAM_COMMENT_SOURCE = { resource: WORKFLOW_DIAGRAM, eventTypes: ["comment", "reaction"] };

/**
 * Where the current diagram labels a line of 0.4.0: where it starts, except Acknowledge's failure, which 0.4.0 ends
 * `failed` and the diagram `notAcknowledged`. Pure.
 */
const labelledAs = (from: LineStart): LineStart =>
  "step" in from && from.step === "acknowledge" && from.endState === "failed" ? { step: "acknowledge", endState: "notAcknowledged" } : from;

type InstalledWorkflow = Omit<Workflow.WorkflowDefinition<typeof original.task.fields>, "runnableSteps"> & { readonly runnableSteps: typeof originalSteps };

/**
 * Install the published 0.4.0 worker, prompt, graph and provenance without any model requirements, taking tasks from
 * diagram comments only. Only the labels come from the current diagram. Match a guard by outcome because the
 * destination of a valid draft is different in 0.4.0, which posts it immediately. What the diagram doesn't label keeps
 * what 0.4.0 has.
 */
export const withoutStyleJudge = (diagram: WorkflowGraph): InstalledWorkflow => ({
  ...original,
  maybeReview: Option.none(),
  runnableSteps: originalSteps,
  eventMappers: {},
  graph: {
    ...original.graph,
    ...Option.match(Option.fromUndefinedOr(diagram.title), { onNone: () => ({}), onSome: (title) => ({ title }) }),
    events: original.graph.events.map((event) => (event.kind === "task" ? { ...event, source: { ...DIAGRAM_COMMENT_SOURCE } } : event)),
    steps: original.graph.steps.map((step) =>
      pipe(
        Array.findFirst(diagram.steps, (other) => other.id === step.id),
        Option.flatMap((other) => Option.fromUndefinedOr(other.activity)),
        Option.match({ onNone: () => step, onSome: (activity) => ({ ...step, activity }) }),
      ),
    ),
    lines: original.graph.lines.map((line) =>
      pipe(
        Array.findFirst(diagram.lines, (other) => sameStart(other.from, labelledAs(line.from))),
        Option.flatMap((other) => Option.fromUndefinedOr(other.guard)),
        Option.match({ onNone: () => line, onSome: (guard) => ({ ...line, guard }) }),
      ),
    ),
  },
});
