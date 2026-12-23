import type { WorkflowGraph } from "@jive-sh/workflow-platform"
import { commentAnswering as original } from "comment-answering-v04/workflows"

/**
 * Install the published 0.4.0 worker, prompt, graph and provenance until the organization binds a style judge.
 * Only the labels come from the current diagram. Match a guard by outcome because the destination of a valid
 * draft is different in 0.4.0, which posts it immediately.
 */
export const withoutStyleJudge = (diagram: WorkflowGraph): typeof original => {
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
        const from = line.from
        if (!("step" in from)) return line
        const guard = diagram.lines.find(other => "step" in other.from &&
          other.from.step === from.step && other.from.endState === from.endState)?.guard
        return guard === undefined ? line : { ...line, guard }
      }),
    },
  }
}
