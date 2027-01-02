/** The definition an organization installs with only the comment sources it has. */
import { describe, expect, expectTypeOf, test } from "bun:test";
import { problemsOf, withEventMapper, type WorkflowGraph } from "@jive-sh/workflow-platform";
import { Cause, Exit, Option, Record } from "effect";
import { commentAnswering } from "./generated/workflows";
import { withoutStyleJudge } from "./index";
import { DOCUMENT_EVENT, documentCommentFields } from "./sources/document-events";
import { PULL_REQUEST_EVENT, pullRequestCommentFields } from "./sources/pull-request-events";
import { FakeComments, FakeDocument, FakePullRequests, RUN_DEFAULTS, runStored, runTask, ScriptedAgent, ScriptedJev } from "./testing/harness";
import { PROVIDER_SOURCES, type ProviderSource, withSources } from "./with-sources";

/** The model resources the ten-step definition declares whatever its sources. */
const MODELS = ["styleJudge", "writer1", "writer2", "writer3", "writer4"];
const answerJson = (text: string) => JSON.stringify({ kind: "answer", text });

/** What a graph declares and names: its resources, its start events and their lines, and the resources its steps' effects and grants name. */
const namedIn = (graph: WorkflowGraph) => ({
  resources: Object.keys(Option.getOrElse(Option.fromUndefinedOr(graph.resources), () => ({}))).toSorted(),
  events: graph.events.map((event) => event.id),
  lines: graph.lines.flatMap((line) => ("event" in line.from ? [line.from.event] : [])),
  effects: [
    ...new Set(
      graph.steps
        .flatMap((step) => Option.toArray(Option.fromUndefinedOr(step.activity)))
        .flatMap((activity) => Option.toArray(Option.fromUndefinedOr(activity.effects)).flat())
        .flatMap((effect) => ("resource" in effect ? [effect.resource] : [])),
    ),
  ].toSorted(),
  granted: [
    ...new Set(
      graph.steps
        .flatMap((step) => Option.toArray(Option.fromUndefinedOr(step.access)))
        .flatMap((access) => Option.toArray(Option.fromUndefinedOr(access.resources)).flat()),
    ),
  ]
    .filter((name) => !MODELS.includes(name))
    .toSorted(),
});

describe("withSources on the ten-step definition", () => {
  test.each<{ readonly name: string; readonly sources: ReadonlyArray<ProviderSource>; readonly events: ReadonlyArray<string> }>([
    { name: "no provider source", sources: [], events: ["task"] },
    { name: "pull requests", sources: ["repository"], events: ["task", "pullRequestComment"] },
    { name: "a document", sources: ["document"], events: ["task", "documentComment"] },
    { name: "both", sources: ["repository", "document"], events: ["task", "pullRequestComment", "documentComment"] },
  ])("with $name declares, starts at and names only the diagram's source and those", ({ sources, events }) => {
    const installed = withSources(commentAnswering, sources);
    expect(problemsOf(installed.graph)).toEqual([]);
    expect(namedIn(installed.graph)).toEqual({
      resources: [...MODELS, ...sources].toSorted(),
      events: [...events],
      lines: [...events],
      effects: ["styleJudge", "workflow-diagram", ...sources].toSorted(),
      granted: [...sources].toSorted(),
    });
    // The steps' own grants and effects, which the worker gives a run by, lose only the sources left out.
    const isKept = (name: string) => !PROVIDER_SOURCES.some((source) => source === name && !sources.includes(source));
    const namedBy = (maybeActivity: Option.Option<{ readonly effects: ReadonlyArray<{ readonly op: string }> }>) =>
      Option.toArray(maybeActivity)
        .flatMap((activity) => activity.effects)
        .flatMap((effect) => ("resource" in effect && typeof effect.resource === "string" ? [effect.resource] : []));
    for (const [id, step] of Object.entries(installed.runnableSteps)) {
      const before = Option.getOrThrow(Record.get(commentAnswering.runnableSteps, id));
      expect(step.access.resources).toEqual(before.access.resources.filter(isKept));
      expect(namedBy(step.maybeActivity)).toEqual(namedBy(before.maybeActivity).filter(isKept));
    }
  });

  test("with both sources is the compiled definition's graph, unchanged", () => {
    expect(withSources(commentAnswering, ["repository", "document"]).graph).toEqual(commentAnswering.graph);
  });

  test("leaves out the mapper of a source it leaves out, and takes no mapper for it afterwards", () => {
    const mapped = withEventMapper(withEventMapper(commentAnswering, PULL_REQUEST_EVENT, pullRequestCommentFields), DOCUMENT_EVENT, documentCommentFields);
    expect(Object.keys(withSources(mapped, ["document"]).eventMappers)).toEqual([DOCUMENT_EVENT]);
    expect(() => withEventMapper(withSources(commentAnswering, ["document"]), PULL_REQUEST_EVENT, pullRequestCommentFields)).toThrow(
      "Cannot attach event mapper to unknown event pullRequestComment",
    );
  });

  test("takes only the names of sources", () => {
    expectTypeOf<Parameters<typeof withSources>[1]>().toEqualTypeOf<ReadonlyArray<"repository" | "document">>();
    expect(PROVIDER_SOURCES).toEqual(["repository", "document"]);
  });
});

describe("a definition installed with only a document", () => {
  const installed = withSources(commentAnswering, ["document"]);

  test("answers diagram and document comments with only the document bound: no repository is given to its runs", async () => {
    const diagram = new FakeComments();
    const onDiagram = diagram.add({ author: { kind: "person", account: "member" }, text: "Why?" });
    const gitHost = new FakePullRequests();
    const base = { ...RUN_DEFAULTS, workflow: installed, jev: new ScriptedJev(), gitHost };
    const fromDiagram = await runTask({
      ...base,
      comments: diagram,
      agent: new ScriptedAgent([answerJson("Because.")]),
      fields: { source: "workflow-diagram", comment: onDiagram, event: "comment" },
    });
    expect(fromDiagram.end).toBe("answered");
    const document = new FakeDocument();
    const onDocument = document.comment({ author: "Bo", text: "Why?", maybeQuoted: Option.none() });
    const fromDocument = await runTask({
      ...base,
      comments: new FakeComments(),
      maybeDocument: Option.some(document),
      agent: new ScriptedAgent([answerJson("Because.")]),
      fields: { source: "document", comment: onDocument, event: "comment" },
    });
    expect(fromDocument.end).toBe("answered");
    expect(gitHost.calls).toEqual([]);
  });

  test.each([
    { name: "a pull request comment's, on a definition without pull requests", workflow: installed, source: "repository", comment: "acme/site#12/901" },
    { name: "a document comment's, on a definition without documents", workflow: withSources(commentAnswering, []), source: "document", comment: "d0c/k1" },
  ])("a stored task that is $name fails at Decide with why, and reads and writes nothing", async ({ workflow, source, comment }) => {
    const gitHost = new FakePullRequests();
    gitHost.add({ number: 12, author: "ana", body: "@clanker why?" });
    const document = new FakeDocument();
    document.comment({ author: "Bo", text: "Why?", maybeQuoted: Option.none() });
    const exit = await runStored({
      workflow,
      step: "decide",
      fields: { source, comment, event: "comment" },
      draft: "",
      gitHost,
      maybeDocument: Option.some(document),
    });
    expect(Option.map(Exit.getCause(exit), Cause.pretty)).toEqual(
      Option.some(expect.stringContaining(`the run was given no ${source} to read comments from: the workflow is installed without that source`)),
    );
    expect([...gitHost.calls, ...document.calls]).toEqual([]);
    expect([...gitHost.writes, ...document.writes]).toEqual([]);
  });
});

test("withoutStyleJudge installed with no provider source keeps 0.9.4's graph", () => {
  const installed = withoutStyleJudge(commentAnswering.graph);
  expect(withSources(installed, []).graph).toEqual(installed.graph);
  expect(namedIn(withSources(installed, []).graph)).toMatchObject({ resources: [], events: ["task"], effects: ["workflow-diagram"], granted: [] });
});
