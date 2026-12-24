import { sameStart, type WorkflowGraph } from "@jive-sh/workflow-platform"
import { commentAnswering as original } from "./generated/v04/generated/workflows"

type InstalledWorkflow = Omit<typeof original, "graph"> & { readonly graph: WorkflowGraph }

/**
 * Install the published 0.4.0 worker, prompt, graph and provenance without any model requirements.
 * Only the labels come from the current diagram. Match a guard by outcome because the destination of a valid
 * draft is different in 0.4.0, which posts it immediately.
 */
export const withoutStyleJudge = (diagram: WorkflowGraph): InstalledWorkflow => {
  const source = diagram.events.find(event => event.kind === "task")?.source
  return {
    ...original,
    graph: {
      ...original.graph,
      title: diagram.title,
      events: original.graph.events.map(event => event.kind === "task" ? { ...event, source } : event),
      steps: original.graph.steps.map(step => ({
        ...step, activity: diagram.steps.find(other => other.id === step.id)?.activity,
      })),
      lines: original.graph.lines.map(line => {
        const guard = diagram.lines.find(other => sameStart(other.from, line.from))?.guard
        return guard === undefined ? line : { ...line, guard }
      }),
    },
  }
}
