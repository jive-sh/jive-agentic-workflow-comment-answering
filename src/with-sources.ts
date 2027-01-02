import type { ResourceEventMapper, StepAccess, StepActivity, WorkflowGraph } from "@jive-sh/workflow-platform";
import { Option, Record } from "effect";
import { DOCUMENT_SOURCE } from "./sources/document";
import { PULL_REQUEST_SOURCE } from "./sources/pull-request";

/** The comment sources that are a provider's resource, which an organization chooses among; diagram comments are always answered. */
export const PROVIDER_SOURCES = [PULL_REQUEST_SOURCE, DOCUMENT_SOURCE] as const;

/** A comment source an organization may install the workflow with: `repository` for pull requests, `document` for a document. */
export type ProviderSource = (typeof PROVIDER_SOURCES)[number];

/** What of a definition a choice of sources changes: its graph, its steps' grants and its start events' mappers. */
interface Definition {
  readonly graph: WorkflowGraph;
  readonly runnableSteps: Readonly<Record<string, { readonly access: StepAccess; readonly maybeActivity: Option.Option<StepActivity> }>>;
  readonly eventMappers: Readonly<Record<string, ResourceEventMapper>>;
}

/**
 * The definition with only the comment sources an organization has: diagram comments, always, and each of `sources`.
 * Everything of a source it leaves out is gone: the resource it declares, its start event and that event's line and
 * mapper, the effects the steps say they have on it, and the steps' grant of it. So an organization binds only the sources
 * it names, and the platform, which starts no task of a workflow with a declared resource left unbound, starts its tasks.
 * A task of a source left out that is still stored fails at Decide with why, writing nothing. It works on the ten-step
 * definition and on `withoutStyleJudge`'s, which reads diagram comments only. Pure.
 */
export const withSources = <W extends Definition>(workflow: W, sources: ReadonlyArray<ProviderSource>): W => {
  const isLeftOut = (resource: string) => PROVIDER_SOURCES.some((source) => source === resource && !sources.includes(source));
  const kept = (resources: ReadonlyArray<string>) => resources.filter((resource) => !isLeftOut(resource));
  const keptEffects = <E extends { readonly op: string }>(effects: ReadonlyArray<E>) =>
    effects.filter((effect) => !("resource" in effect && typeof effect.resource === "string" && isLeftOut(effect.resource)));
  const { graph } = workflow;
  const steps: Definition["runnableSteps"] = workflow.runnableSteps;
  const mappers: Definition["eventMappers"] = workflow.eventMappers;
  const leftOutEvents = graph.events.flatMap((event) =>
    (event.kind === "task" || event.kind === "request") && Option.exists(Option.fromUndefinedOr(event.source), ({ resource }) => isLeftOut(resource))
      ? [event.id]
      : [],
  );
  return {
    ...workflow,
    graph: {
      ...graph,
      ...Option.match(Option.fromUndefinedOr(graph.resources), {
        onNone: () => ({}),
        onSome: (resources) => ({ resources: Record.filter(resources, (_declared, name) => !isLeftOut(name)) }),
      }),
      events: graph.events.filter((event) => !leftOutEvents.includes(event.id)),
      lines: graph.lines.filter((line) => !("event" in line.from && leftOutEvents.includes(line.from.event))),
      steps: graph.steps.map((step) => ({
        ...step,
        ...Option.match(Option.fromUndefinedOr(step.activity), {
          onNone: () => ({}),
          onSome: (activity) =>
            Option.match(Option.fromUndefinedOr(activity.effects), {
              onNone: () => ({}),
              onSome: (effects) => ({ activity: { ...activity, effects: keptEffects(effects) } }),
            }),
        }),
        ...Option.match(Option.fromUndefinedOr(step.access), {
          onNone: () => ({}),
          onSome: (access) =>
            Option.match(Option.fromUndefinedOr(access.resources), {
              onNone: () => ({}),
              onSome: (resources) => ({ access: { ...access, resources: kept(resources) } }),
            }),
        }),
      })),
    },
    runnableSteps: Record.map(steps, (step) => ({
      ...step,
      access: { ...step.access, resources: kept(step.access.resources) },
      maybeActivity: Option.map(step.maybeActivity, (activity) => ({ ...activity, effects: keptEffects(activity.effects) })),
    })),
    eventMappers: Record.filter(mappers, (_mapper, id) => !leftOutEvents.includes(id)),
  };
};
