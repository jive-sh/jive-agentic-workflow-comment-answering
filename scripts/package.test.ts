import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { problemsOf } from "@jive-sh/workflow-platform";
import { Effect, FileSystem, Option, Path, pipe } from "effect";
import manifest from "../dist/base/package.json";
import source from "../package.json";
import { FakeComments, RUN_DEFAULTS, runTask, ScriptedAgent, ScriptedJev } from "../src/testing/harness";

// The organization imports emitted JavaScript at the root and the generated TypeScript at both subpaths.
const entry = (path: string) => new URL(path, new URL("../dist/base/", import.meta.url)).href;

test("the packaged worker differs from npm 0.4.0 only in its isolated platform imports", () =>
  pipe(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workflows = yield* path.fromFileUrl(new URL(import.meta.resolve("comment-answering-v04/workflows")));
      const published = path.dirname(path.dirname(workflows));
      const packaged = yield* path.fromFileUrl(new URL(entry("./src/generated/v04/")));
      for (const file of yield* fs.readDirectory(published, { recursive: true })) {
        if (!file.endsWith(".ts") || file.startsWith("testing" + path.sep)) continue;
        const original = yield* fs.readFileString(path.join(published, file));
        const copy = yield* fs.readFileString(path.join(packaged, file));
        expect(copy).not.toContain('"@jive-sh/workflow-platform"');
        expect(copy.replaceAll('"workflow-platform-v1"', '"@jive-sh/workflow-platform"')).toBe(original);
      }
    }),
    Effect.provide(BunServices.layer),
    Effect.runPromise,
  ));

test("the built package installs the original nine-step worker alongside the new diagram", async () => {
  const { withoutStyleJudge }: typeof import("../src/index") = await import(entry(manifest.exports["."].import));
  const { commentAnswering, workflows }: typeof import("../src/generated/workflows") = await import(entry(manifest.exports["./workflows"]));
  const { workflowNames }: typeof import("../src/generated/workflow-names") = await import(entry(manifest.exports["./workflow-names"]));
  expect(workflowNames).toEqual(["commentAnswering"]);
  expect(workflows).toEqual([commentAnswering]);
  expect(commentAnswering.package).toMatchObject({
    value: {
      name: source.name,
      version: source.version,
      repository: "https://github.com/jive-sh/jive-agentic-workflow-comment-answering",
    },
  });
  expect(commentAnswering.graph.steps).toHaveLength(10);
  expect(problemsOf(commentAnswering.graph)).toEqual([]);
  expect(manifest.dependencies["workflow-platform-v1"]).toBe("npm:@jive-sh/workflow-platform@1.18.1");

  const workflow = withoutStyleJudge(commentAnswering.graph);
  expect(workflow.name).toBe(workflowNames[0]);
  expect(workflow.package).toMatchObject({
    value: {
      name: manifest.name,
      version: "0.4.0",
      repository: "https://github.com/jive-sh/jive-agentic-workflow-comment-answering",
    },
  });
  expect(problemsOf(workflow.graph)).toEqual([]);
  expect(workflow.graph.steps).toHaveLength(9);
  for (const line of workflow.graph.lines) expect(line).toHaveProperty("guard", expect.stringMatching(/\S/));
  expect(Object.keys(workflow.runnableSteps)).toEqual([
    "decide",
    "markSeen",
    "answer",
    "checkReply",
    "postReply",
    "acknowledge",
    "work",
    "checkWork",
    "reportOutcome",
  ]);
  expect(workflow.graph).not.toHaveProperty("resources");
  expect(workflow.graph).not.toHaveProperty("modelGroups");
  const comments = new FakeComments();
  const comment = comments.add({ author: { kind: "person", account: "member" }, text: "Change the limit." });
  const jev = new ScriptedJev();
  const agent = new ScriptedAgent([JSON.stringify({ kind: "plan", text: "Change the limit." })]);
  const plan = await runTask({ ...RUN_DEFAULTS, workflow, comments, agent, jev, fields: { source: "workflow-diagram", comment, event: "comment" } });
  expect(plan.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "postReply"]);
  expect(plan.end).toBe("planned");
  expect(plan.selections).toEqual([]);
  expect(comments.find("c2").text).toBe("🤖: **Plan**\n\nChange the limit.");

  comments.personReacts({ comment: "c2", emoji: "👍" });
  const worker = new ScriptedAgent([JSON.stringify({ summary: "Changed the limit.", link: "https://example.org/change" })]);
  const done = await runTask({
    ...RUN_DEFAULTS,
    workflow,
    comments,
    agent: worker,
    jev,
    maybeRunTwice: Option.some("acknowledge"),
    fields: { source: "workflow-diagram", comment: "c2", event: "reaction" },
  });
  expect(done.trace).toEqual(["decide", "acknowledge", "work", "checkWork", "reportOutcome"]);
  expect(done.end).toBe("done");
  expect(done.selections).toEqual([]);
  expect(comments.writes).toEqual(["react 👀 c1", "reply c2", "unreact 👀 c1", "reply c3", "edit c3"]);
  expect(comments.find("c3").text).toBe("🤖: Done in https://example.org/change\n\nChanged the limit.");
  expect(jev.asked).toEqual([]);
});
