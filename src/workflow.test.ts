/** One comment through the whole workflow, on fakes of the services its steps declare. */
import { describe, expect, test } from "bun:test";
import {
  activityOfGraph,
  AgentRunner,
  FileStore,
  type GraphStep,
  jev,
  MODEL_BINDING_DEFAULTS,
  problemsOf,
  Resources,
  selectModel,
  type Tasks,
  WorkflowComments,
} from "@jive-sh/workflow-platform";
import { Array, Effect, Option, pipe, Record, Struct } from "effect";
import { commentAnswering as original } from "./generated/v04/generated/workflows";
import { commentAnswering } from "./generated/workflows";
import { withoutStyleJudge } from "./index";
import { STYLE_JUDGE } from "./steps/shared";
import { FakeComments, KeyClaims, MemoryFiles, RUN_DEFAULTS, runStep, runTask, ScriptedAgent, ScriptedJev } from "./testing/harness";

const PERSON = { kind: "person", account: "member" } as const;
const CLANKER = { kind: "agent", agent: "clanker", workflow: "commentAnswering", run: "r" } as const;

/** The task the organization creates for a new comment, and for a reaction to one. */
const commented = (comment: string) => ({ source: "workflow-diagram", comment, event: "comment" }) as const;
const reacted = (comment: string) => ({ source: "workflow-diagram", comment, event: "reaction" }) as const;

/** The current workflow with a judge that passes every draft. */
const DEFAULTS = { ...RUN_DEFAULTS, workflow: commentAnswering, jev: new ScriptedJev() };

const found = <A>(items: ReadonlyArray<A>, isWanted: (item: A) => boolean) => Option.getOrThrow(Array.findFirst(items, isWanted));
/** What a step of a graph says it does, where it says anything. */
const effectsOf = (step: GraphStep) =>
  pipe(
    Option.fromUndefinedOr(step.activity),
    Option.flatMap((activity) => Option.fromUndefinedOr(activity.effects)),
    Option.filter((effects) => effects.length > 0),
  );
/** What an agent was asked in its `call`th run, counted from 0. */
const askedOf = <A>({ asked }: { readonly asked: ReadonlyArray<A> }, call: number) => Option.getOrThrow(Array.get(asked, call));

test("the diagram distinguishes unbound model requirements from connector display names", () => {
  const activity = activityOfGraph(commentAnswering.graph, { [STYLE_JUDGE]: jev });
  // One start event for each source: the diagram's keeps the id the organization's server makes its tasks at, and a mapper
  // makes tasks of the providers' events.
  expect(activity.inputs).toMatchObject([
    { name: "event", id: "task", resource: "workflow-diagram", eventTypes: ["comment", "reaction"] },
    { name: "event", id: "pullRequestComment", resource: "repository", eventTypes: ["pull_request.comment.created", "pull_request.comment.reacted"] },
    { name: "event", id: "documentComment", resource: "document", eventTypes: ["document.comment"] },
  ]);
  const step = (id: string) => found(activity.steps, (one) => one.id === id);
  expect(step("answer").kind).toBe("agent");
  expect(step("checkReply").kind).toBe("code");
  expect(step("checkStyle")).toMatchObject({ kind: "decision", modelGroup: "checking", models: [{ ...jev, name: "jev-latest" }] });
  const unbound = activityOfGraph(commentAnswering.graph);
  expect(found(unbound.steps, (one) => one.id === "checkStyle")).toHaveProperty("models", [{ kind: "classification", icon: "", name: "jev-latest" }]);
  expect(unbound).toHaveProperty("modelGroups.drafting.choices", [
    { icon: "", name: "claude-opus-5-5" },
    { icon: "", name: "claude-opus-5-5" },
    { icon: "", name: "claude-opus-5-5" },
    { icon: "", name: "gpt-6.2-sol" },
  ]);
  expect(found(activity.edges, (edge) => edge.from === "checkStyle" && edge.to === "answer")).toHaveProperty("guard", "Revise the style");
  expect(step("reportOutcome")).toHaveProperty("effects", [
    { op: "action", resource: "workflow-diagram", name: "edit" },
    { op: "action", resource: "repository", name: "editPullRequestComment" },
    { op: "action", resource: "document", name: "editReply" },
  ]);
});

test("each compiled input and outcome has one named queue, including failures and retries", () => {
  const { graph, runnableSteps } = commentAnswering;
  expect(problemsOf(graph)).toEqual([]);
  expect(found(graph.lines, (line) => "event" in line.from)).toHaveProperty("guard", "Comment or reaction received");
  for (const step of graph.steps) {
    expect(step.endStates.length).toBeGreaterThan(0);
    const labels = pipe(
      Record.get(runnableSteps, step.id),
      Option.map((runnable) => runnable.outcomeLabels),
      Option.getOrThrow,
    );
    for (const outcome of step.endStates) {
      const lines = graph.lines.filter(({ from }) => "step" in from && from.step === step.id && from.endState === outcome);
      expect(lines).toHaveLength(1);
      const label = Option.getOrThrow(Option.fromUndefinedOr(labels.get(outcome)));
      expect(label).toMatch(/\S/);
      for (const line of lines) expect(line).toHaveProperty("guard", label);
    }
  }
});

test("only the two agents and the style decision receive model grants, and each step that reads or writes comments the repository and the document", () => {
  const { graph, runnableSteps } = commentAnswering;
  expect(graph.steps).toHaveLength(10);
  const writer = { provider: "agentic", type: "generative-inference", permissions: ["generate"] };
  expect(graph).toHaveProperty("resources", {
    writer1: writer,
    writer2: writer,
    writer3: writer,
    writer4: writer,
    styleJudge: { provider: "classifier", type: "classifier", permissions: ["classify"] },
    repository: { provider: "git-host", type: "repository", permissions: ["read", "comment"] },
    document: { provider: "document", type: "document", permissions: ["read", "comment"] },
  });
  const writers = ["writer1", "writer2", "writer3", "writer4"];
  const sources = ["repository", "document"];
  const comments = { group: Option.none(), grants: Option.some(sources) };
  const agent = { group: Option.some("drafting"), grants: Option.some([...writers, ...sources]) };
  const granted: Readonly<Record<string, typeof agent>> = {
    decide: comments,
    markSeen: comments,
    answer: agent,
    postReply: comments,
    acknowledge: comments,
    work: agent,
    reportOutcome: comments,
    checkStyle: { group: Option.some("checking"), grants: Option.some(["styleJudge"]) },
  };
  for (const step of graph.steps) {
    const { group, grants } = Option.getOrElse(Record.get(granted, step.id), () => ({ group: Option.none(), grants: Option.none() }));
    const runnable = Option.getOrThrow(Record.get(runnableSteps, step.id));
    const access = Option.getOrThrow(Option.fromUndefinedOr(step.access));
    expect(Option.fromUndefinedOr(step.modelGroup)).toEqual(group);
    expect(runnable.maybeModelGroup).toEqual(group);
    expect(Option.fromUndefinedOr(access.resources)).toEqual(grants);
    expect(runnable.access.resources).toEqual(Option.getOrElse(grants, () => []));
  }
});

test("each step may use only these services and tasks, and a run that fails is tried again three times where it leaves the package", () => {
  const comments = [WorkflowComments.WorkflowComments, Resources.Resources];
  const files = FileStore.FileStore;
  const agent = AgentRunner.AgentRunner;
  const none = { read: [], write: [] };
  const maybeThreeTimes = Option.some({ limit: 3, delayMs: 60_000, giveUp: "failed" });
  const maybeThreeTimesThenNotAcknowledged = Option.some({ limit: 3, delayMs: 60_000, giveUp: "notAcknowledged" });
  const declared = Record.map(commentAnswering.runnableSteps, ({ access, maybeRetries }) => ({ services: access.services, tasks: access.tasks, maybeRetries }));
  expect<object>(declared).toEqual({
    decide: { services: comments, tasks: none, maybeRetries: maybeThreeTimes },
    markSeen: { services: comments, tasks: none, maybeRetries: maybeThreeTimes },
    answer: { services: [agent, ...comments], tasks: none, maybeRetries: maybeThreeTimes },
    checkReply: { services: [files], tasks: none, maybeRetries: Option.none() },
    checkStyle: { services: [files, Resources.Resources], tasks: none, maybeRetries: maybeThreeTimes },
    postReply: { services: [...comments, files], tasks: none, maybeRetries: maybeThreeTimes },
    acknowledge: { services: comments, tasks: { read: [], write: ["commentAnswering"] }, maybeRetries: maybeThreeTimesThenNotAcknowledged },
    work: { services: [agent, ...comments], tasks: none, maybeRetries: maybeThreeTimes },
    checkWork: { services: [files], tasks: none, maybeRetries: Option.none() },
    reportOutcome: { services: [...comments, files], tasks: none, maybeRetries: maybeThreeTimes },
  });
});

const answerJson = (text: string) => JSON.stringify({ kind: "answer", text });
const planJson = (text: string) => JSON.stringify({ kind: "plan", text });

test("each agent uses the first eligible connector, including two connectors offering the same model", () => {
  const { graph } = commentAnswering;
  const agents = graph.steps.filter((step) => step.kind === "agent");
  expect(agents).toHaveLength(2);
  for (const step of agents) {
    const group = pipe(
      Option.all({ groups: Option.fromUndefinedOr(graph.modelGroups), id: Option.fromUndefinedOr(step.modelGroup) }),
      Option.flatMap(({ groups, id }) => Record.get(groups, id)),
      Option.getOrThrow,
    );
    const available = new Set(["writer1", "writer2", "writer3", "writer4"]);
    const select = () =>
      selectModel({
        group,
        resolve: ({ resource }) => Option.some({ ...MODEL_BINDING_DEFAULTS, connector: `Fixture ${resource}`, icon: "", available: available.has(resource) }),
      });
    for (const resource of [...available]) {
      const model = resource === "writer4" ? "gpt-6.2-sol" : "claude-opus-5-5";
      expect(Option.getOrThrow(select())).toMatchObject({ resource, model, connector: `Fixture ${resource}` });
      available.delete(resource);
    }
    expect(select()).toEqual(Option.none());
  }
});

test("the unbound workflow runs 0.4.0's graph unchanged with the shared diagram labels", async () => {
  const workflow = withoutStyleJudge(commentAnswering.graph);
  // The same end states, grants and retries, under a worker of today; Decide, Acknowledge and Check work run today's code.
  expect(Object.keys(workflow.runnableSteps)).toEqual(Object.keys(original.runnableSteps));
  for (const [id, step] of Object.entries(original.runnableSteps)) {
    const { kind, endStates, access, maybeRetries } = Option.getOrThrow(Record.get(workflow.runnableSteps, id));
    const tasks = Option.getOrElse(Option.fromUndefinedOr(step.access.tasks), () => ({ read: [], write: [] }));
    expect({ kind, endStates, access, maybeRetries }).toEqual({
      kind: step.kind,
      endStates: step.endStates,
      access: { services: step.access.services, tasks, resources: [] },
      maybeRetries: Option.fromUndefinedOr(step.retries),
    });
  }
  expect(workflow.task).toBe(original.task);
  expect(workflow.package).toBe(original.package);
  expect(workflow.package).toMatchObject({ value: { version: "0.4.0" } });
  const { steps, events, lines } = workflow.graph;
  expect(problemsOf(workflow.graph)).toEqual([]);
  expect(steps).toHaveLength(9);
  expect(workflow.graph).not.toHaveProperty("modelGroups");
  expect(workflow.graph).not.toHaveProperty("resources");
  expect(found(lines, (line) => "event" in line.from)).toHaveProperty("guard", "Comment or reaction received");
  // Only labels were added to the 0.4.0 graph.
  expect({
    ...Struct.omit(workflow.graph, ["title"]),
    steps: steps.map((step) => Struct.omit(step, ["activity"])),
    events: events.map((event) => (event.kind === "task" ? { kind: event.kind, id: event.id } : event)),
    lines: lines.map((line) => Struct.omit(line, ["guard"])),
  }).toStrictEqual(original.graph);
  expect(workflow.graph).toHaveProperty("title", "Comment answering");
  // Its tasks come from diagram comments only, as 0.9.4's did, whatever the current diagram's start event names.
  expect(events).toEqual([{ id: "task", kind: "task", source: { resource: "workflow-diagram", eventTypes: ["comment", "reaction"] } }]);
  // Its labels are the current diagram's.
  for (const step of steps) {
    const activity = Option.getOrThrow(Option.fromUndefinedOr(found(commentAnswering.graph.steps, (other) => other.id === step.id).activity));
    expect(activity.description).toMatch(/\S/);
    expect(step).toMatchObject({ activity: Struct.omit(activity, ["effects"]) });
  }
  // What its steps do reaches diagram comments only, as 0.9.4 said, however many sources the current diagram has.
  const onDiagram = (name: string) => ({ op: "action" as const, resource: "workflow-diagram", name });
  expect(Object.fromEntries(steps.flatMap((step) => Option.toArray(Option.map(effectsOf(step), (effects) => [step.id, effects] as const))))).toEqual({
    decide: [onDiagram("get")],
    markSeen: [onDiagram("react")],
    answer: [onDiagram("get")],
    postReply: [onDiagram("get"), onDiagram("reply"), onDiagram("react")],
    acknowledge: [onDiagram("get"), onDiagram("reply")],
    work: [onDiagram("get")],
    reportOutcome: [onDiagram("edit")],
  });
  expect(found(lines, ({ from }) => "step" in from && from.step === "checkReply" && from.endState === "ok")).toMatchObject({
    to: { step: "postReply" },
    guard: "Draft verified",
  });
  // 0.4.0's Acknowledge ends `failed` where the diagram's ends `notAcknowledged`, and takes that line's label.
  const acknowledgeFails = found(lines, ({ from }) => "step" in from && from.step === "acknowledge" && from.endState === "failed");
  expect(acknowledgeFails).toHaveProperty("guard", "Acknowledgement failed");
  const comments = new FakeComments();
  const comment = comments.add({ author: PERSON, text: "What changed?" });
  const judge = new ScriptedJev();
  const agent = new ScriptedAgent(["invalid", answerJson("The limit changed.")]);
  const result = await runTask({ ...RUN_DEFAULTS, workflow, comments, agent, jev: judge, maybeRunTwice: Option.some("postReply"), fields: commented(comment) });
  expect(result.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "answer", "checkReply", "postReply"]);
  expect(result.end).toBe("answered");
  expect(askedOf(agent, 0)).toHaveProperty("maybeInstructions", Option.some(expect.stringContaining("by its id in the graph")));
  expect(result.selections).toEqual([]);
  expect(comments.writes).toEqual([`react 👀 ${comment}`, "reply c2", `unreact 👀 ${comment}`]);
  expect(judge.asked).toEqual([]);
});

test("a diagram without labels, title or activity leaves the 0.4.0 graph as it was published, taking tasks from diagram comments", () => {
  const bare = {
    ...Struct.omit(commentAnswering.graph, ["title"]),
    events: commentAnswering.graph.events.map((event) => (event.kind === "task" ? { kind: event.kind, id: event.id } : event)),
    steps: commentAnswering.graph.steps.map((step) => Struct.omit(step, ["activity"])),
    lines: commentAnswering.graph.lines.map((line) => Struct.omit(line, ["guard"])),
  };
  const diagramComments = { resource: "workflow-diagram", eventTypes: ["comment", "reaction"] };
  const published = {
    ...original.graph,
    events: original.graph.events.map((event) => (event.kind === "task" ? { ...event, source: diagramComments } : event)),
  };
  expect(JSON.stringify(withoutStyleJudge(bare).graph)).toBe(JSON.stringify(published));
});

describe("a person's comment on a workflow element", () => {
  test("a question is seen, answered once with the agent prefix, and its 👀 taken off", async () => {
    const comments = new FakeComments();
    const asked = comments.add({ author: PERSON, text: "Why does Judge run twice?" });
    const agent = new ScriptedAgent([answerJson("Judge runs once per draft round.")]);
    const done = await runTask({ ...DEFAULTS, comments, agent, fields: commented(asked) });
    expect(done.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "checkStyle", "postReply"]);
    expect(done.end).toBe("answered");
    expect(done.selections).toEqual([
      { step: "answer", resource: "writer1", model: "claude-opus-5-5", connector: "Fixture writer1" },
      { step: "checkStyle", resource: "styleJudge", model: "jev-latest", connector: "Fixture styleJudge" },
    ]);
    expect(comments.writes).toEqual([`react 👀 ${asked}`, "reply c2", `unreact 👀 ${asked}`]);
    expect(comments.find("c2").text).toBe("🤖: Judge runs once per draft round.");
    expect(comments.find(asked).reactions).toEqual([]);
    expect(done.fields).toMatchObject({ posted: "c2" });
    // Nobody approved anything yet, so the agent that drafts gets no tools.
    expect(askedOf(agent, 0)).toHaveProperty("tools", { kind: "none" });
    // The agent read the comment's place, its conversation and the graph of its version.
    expect(askedOf(agent, 0).prompt).toContain("step:judge of the workflow skillRefinement");
    expect(askedOf(agent, 0).prompt).toContain("[c1] person member: Why does Judge run twice?");
    expect(askedOf(agent, 0)).toHaveProperty("maybeCached", Option.some(expect.stringContaining('"name":"skillRefinement"')));
  });

  test("a request for a change gets a plan, which says it is one", async () => {
    const comments = new FakeComments();
    const asked = comments.add({ author: PERSON, text: "Cap Judge at two rounds." });
    const done = await runTask({ ...DEFAULTS, comments, agent: new ScriptedAgent([planJson("1. Set Judge's round cap to 2.")]), fields: commented(asked) });
    expect(done.end).toBe("planned");
    expect(comments.find("c2").text).toBe("🤖: **Plan**\n\n1. Set Judge's round cap to 2.");
  });

  test("a reply posted before a lost report is not posted again when the step runs again", async () => {
    const comments = new FakeComments();
    const asked = comments.add({ author: PERSON, text: "What does Check reply check?" });
    const agent = new ScriptedAgent([answerJson("Its length and form.")]);
    const done = await runTask({ ...DEFAULTS, comments, agent, fields: commented(asked), maybeRunTwice: Option.some("postReply") });
    expect(done.end).toBe("answered");
    expect(comments.writes.filter((write) => write.startsWith("reply"))).toEqual(["reply c2"]);
    expect(comments.comments.filter((comment) => comment.author.kind === "agent")).toHaveLength(1);
  });
});

describe("what is not for the agent", () => {
  test("an agent's own post ends the task with nothing written", async () => {
    const comments = new FakeComments();
    const root = comments.add({ author: PERSON, text: "Why?" });
    const own = comments.addTo({ author: CLANKER, text: "🤖: Because.", conversation: root });
    const agent = new ScriptedAgent([answerJson("unused")]);
    const done = await runTask({ ...DEFAULTS, comments, agent, fields: commented(own) });
    expect(done.end).toBe("ignored");
    expect(comments.writes).toEqual([]);
    expect(agent.asked).toHaveLength(0);
  });

  test.each([
    { name: "starting with 🤖", text: "🤖: pasted from another agent" },
    { name: "that is only ...", text: " ... " },
  ])("a person's post $name is an agent's, whoever wrote it", async ({ text }) => {
    const comments = new FakeComments();
    const posted = comments.add({ author: PERSON, text });
    const done = await runTask({ ...DEFAULTS, comments, agent: new ScriptedAgent([]), fields: commented(posted) });
    expect(done.end).toBe("ignored");
    expect(comments.writes).toEqual([]);
  });

  const PLAN = "🤖: **Plan**\n\n1. Cap it.";
  test.each([
    { name: "a person's 👍 on a question", author: PERSON, text: "Why?", emoji: "👍", by: PERSON },
    { name: "a person's 👍 on a person's comment that reads like a plan", author: PERSON, text: PLAN, emoji: "👍", by: PERSON },
    { name: "a person's 👍 on an agent's answer", author: CLANKER, text: "🤖: Because.", emoji: "👍", by: PERSON },
    { name: "a person's 👎 on a plan", author: CLANKER, text: PLAN, emoji: "👎", by: PERSON },
    { name: "an agent's 👍 on a plan", author: CLANKER, text: PLAN, emoji: "👍", by: { kind: "agent", agent: "clanker" } as const },
  ])("$name approves nothing", async ({ author, text, emoji, by }) => {
    const comments = new FakeComments();
    const comment = comments.add({ author, text });
    comments.reactBy({ comment, emoji, by });
    const agent = new ScriptedAgent([]);
    const done = await runTask({ ...DEFAULTS, comments, agent, fields: reacted(comment) });
    expect(done.trace).toEqual(["decide"]);
    expect(done.end).toBe("ignored");
    expect(comments.writes).toEqual([]);
    expect(agent.asked).toEqual([]);
  });
});

describe("an approved plan", () => {
  const withPlan = () => {
    const comments = new FakeComments();
    const root = comments.add({ author: PERSON, text: "Cap Judge at two rounds." });
    const plan = comments.addTo({ author: CLANKER, text: "🤖: **Plan**\n\n1. Cap it.", conversation: root });
    return { comments, root, plan };
  };
  const reportJson = (summary: string, link: string) => JSON.stringify({ summary, link });
  const DONE = reportJson("Capped Judge at two rounds.", "https://github.com/jive-sh/x/pull/3");

  test('a person\'s "yes" is acknowledged once, the plan carried out, and the acknowledgement edited into "Done in"', async () => {
    const { comments, root } = withPlan();
    const yes = comments.addTo({ author: PERSON, text: "@clanker Yes.", conversation: root });
    const agent = new ScriptedAgent([DONE]);
    const done = await runTask({ ...DEFAULTS, comments, agent, unavailable: ["writer1", "writer2", "writer3"], fields: commented(yes) });
    expect(done.trace).toEqual(["decide", "acknowledge", "work", "checkWork", "reportOutcome"]);
    expect(done.selections).toEqual([{ step: "work", resource: "writer4", model: "gpt-6.2-sol", connector: "Fixture writer4" }]);
    expect(done.end).toBe("done");
    expect(done.fields).toMatchObject({ plan: "c2", acknowledgement: "c4", workResult: "done" });
    expect(comments.writes).toEqual(["reply c4", "edit c4"]);
    expect(comments.find("c4").text).toBe("🤖: Done in https://github.com/jive-sh/x/pull/3\n\nCapped Judge at two rounds.");
    // The agent works in its working folder, told to carry out exactly the plan it is pointed to.
    expect(askedOf(agent, 0)).toHaveProperty("tools", { kind: "working", folder: ".", maxTurns: 50, mayWrite: ["**"] });
    expect(askedOf(agent, 0).prompt).toContain("The approved plan is [c2]. Carry it out.");
  });

  test("a person's 👍 on the plan approves it too", async () => {
    const { comments, plan } = withPlan();
    comments.personReacts({ comment: plan, emoji: "👍🏽" });
    const done = await runTask({ ...DEFAULTS, comments, agent: new ScriptedAgent([DONE]), fields: reacted(plan) });
    expect(done.end).toBe("done");
  });

  /** Another task of the workflow, where `Tasks.find` reads it. */
  const taskAt = (input: { readonly taskId: string; readonly fields: Readonly<Record<string, unknown>>; readonly at: Tasks.TaskPlace }): Tasks.FoundTask => ({
    ...input,
    workflow: "commentAnswering",
    files: [],
    notes: [],
  });
  /** The task that took `plan` up, as `Tasks.find` reads it once it is done. */
  const takenUpBy = (fields: Readonly<Record<string, unknown>>) => taskAt({ taskId: "task-first", fields, at: { end: "done" } });

  test.each([
    { name: "a 👍 given after it", isThumbsUp: true },
    { name: "the same yes delivered again", isThumbsUp: false },
  ])("$name ends alreadyApproved once the plan was taken up, posting and running nothing more", async ({ isThumbsUp }) => {
    const at = withPlan();
    const yes = at.comments.addTo({ author: PERSON, text: "yes", conversation: at.root });
    const maybeClaims = Option.some(new KeyClaims());
    const first = await runTask({
      ...DEFAULTS,
      comments: at.comments,
      agent: new ScriptedAgent([DONE]),
      fields: commented(yes),
      taskId: "task-first",
      maybeClaims,
    });
    expect(first.end).toBe("done");
    if (isThumbsUp) at.comments.personReacts({ comment: at.plan, emoji: "👍" });
    const fields = isThumbsUp ? reacted(at.plan) : commented(yes);
    const agent = new ScriptedAgent([DONE]);
    const second = await runTask({
      ...DEFAULTS,
      comments: at.comments,
      agent,
      fields,
      taskId: "task-second",
      maybeClaims,
      otherTasks: () => [takenUpBy(first.fields)],
    });
    expect(second.trace).toEqual(["decide", "acknowledge"]);
    expect(second.end).toBe("alreadyApproved");
    expect(second.notes.map(({ note }) => note)).toEqual([`approves the plan ${at.plan}`, `the plan ${at.plan} was taken up by task task-first`]);
    expect(agent.asked).toHaveLength(0);
    expect(at.comments.writes).toEqual(["reply c4", "edit c4"]);
  });

  /** The line into Acknowledge, where an approval waits to be taken, or to be tried again after a failed run. */
  const intoAcknowledge = found(commentAnswering.graph.lines, (line) => "step" in line.to && line.to.step === "acknowledge").id;

  test.each([
    { name: "still in Acknowledge", at: { step: "acknowledge" } },
    { name: "waiting in front of Acknowledge", at: { line: intoAcknowledge } },
    { name: "moved in front of Acknowledge by hand", at: { manual: "acknowledge" } },
  ])("two approvals at once: while the one that holds the plan's key is $name, the other tries again, then ends alreadyApproved", async ({ at }) => {
    const { comments, root, plan } = withPlan();
    const yes = comments.addTo({ author: PERSON, text: "yes", conversation: root });
    comments.personReacts({ comment: plan, emoji: "👍" });
    const claims = new KeyClaims();
    const agent = new ScriptedAgent([DONE]);
    const others: Array<Tasks.FoundTask> = [];
    const organization = {
      comments,
      agent,
      jev: new ScriptedJev(),
      files: new MemoryFiles(),
      gitHost: DEFAULTS.gitHost,
      maybeDocument: Option.none(),
      otherTasks: () => others,
      claims,
    };
    const thumbsUp = { ...reacted(plan), plan };
    const racing = await runTask({
      ...DEFAULTS,
      comments,
      agent,
      fields: commented(yes),
      taskId: "task-yes",
      maybeClaims: Option.some(claims),
      retried: ["acknowledge"],
      beforeStep: (step) => {
        if (step !== "acknowledge") return;
        // Tried again, once the 👍's task has left Acknowledge for Work.
        if (others.length > 0) {
          others.splice(0, others.length, taskAt({ taskId: "task-thumbs-up", fields: thumbsUp, at: { step: "work" } }));
          return;
        }
        // The 👍's Acknowledge runs between this task's Decide and its Acknowledge: it claims the plan and posts the
        // acknowledgement, and the platform still has it at `at`.
        const task = { fields: thumbsUp, files: [], notes: [] };
        const run = runStep({ workflow: commentAnswering, organization, step: "acknowledge", taskId: "task-thumbs-up", task, maybeModelChoice: Option.none() });
        const acknowledged = Effect.runSync(run);
        expect(acknowledged.endState).toBe("acknowledged");
        others.push(taskAt({ taskId: "task-thumbs-up", fields: acknowledged.fields, at }));
      },
      otherTasks: () => others,
    });
    expect(racing.trace).toEqual(["decide", "acknowledge", "acknowledge"]);
    expect(racing.end).toBe("alreadyApproved");
    expect(racing.notes.map(({ note }) => note)).toEqual([`approves the plan ${plan}`, `the plan ${plan} was taken up by task task-thumbs-up`]);
    expect(agent.asked).toHaveLength(0);
    expect(comments.writes).toEqual(["reply c4"]);
    expect(Option.fromUndefinedOr(claims.holders.get(`ack:${plan}`))).toEqual(Option.some("task-thumbs-up"));
  });

  test("a run of Acknowledge whose report was lost goes on while another approval waits in front of it, which then ends alreadyApproved", async () => {
    const { comments, root, plan } = withPlan();
    const yes = comments.addTo({ author: PERSON, text: "yes", conversation: root });
    comments.personReacts({ comment: plan, emoji: "👍" });
    const maybeClaims = Option.some(new KeyClaims());
    const agent = new ScriptedAgent([DONE]);
    // The 👍's task waits in front of Acknowledge all the while this one is taken up, its report lost and tried again.
    const waiting = taskAt({ taskId: "task-thumbs-up", fields: { ...reacted(plan), plan }, at: { line: intoAcknowledge } });
    const first = await runTask({
      ...DEFAULTS,
      comments,
      agent,
      fields: commented(yes),
      taskId: "task-yes",
      maybeClaims,
      maybeRunTwice: Option.some("acknowledge"),
      otherTasks: () => [waiting],
    });
    expect(first.trace).toEqual(["decide", "acknowledge", "work", "checkWork", "reportOutcome"]);
    expect(first.end).toBe("done");
    const done = taskAt({ taskId: "task-yes", fields: first.fields, at: { end: "done" } });
    const second = await runTask({ ...DEFAULTS, comments, agent, fields: reacted(plan), taskId: "task-thumbs-up", maybeClaims, otherTasks: () => [done] });
    expect(second.trace).toEqual(["decide", "acknowledge"]);
    expect(second.end).toBe("alreadyApproved");
    expect(agent.asked).toHaveLength(1);
    expect(comments.writes).toEqual(["reply c4", "edit c4"]);
  });

  test.each([
    { name: "before it posted", hasPosted: false },
    { name: "after it posted and lost its answer", hasPosted: true },
  ])("a holder whose Acknowledge failed $name ends notAcknowledged, and a new approval carries the plan out once", async ({ hasPosted }) => {
    const { comments, root, plan } = withPlan();
    const yes = comments.addTo({ author: PERSON, text: "yes", conversation: root });
    const maybeClaims = Option.some(new KeyClaims());
    const agent = new ScriptedAgent([DONE]);
    const failed = await runTask({
      ...DEFAULTS,
      comments,
      agent,
      fields: commented(yes),
      taskId: "task-yes",
      maybeClaims,
      retried: ["acknowledge"],
      // The server refuses every reply from the first run on; with `hasPosted`, that run's post landed before its answer was lost.
      beforeStep: (step) => {
        if (step !== "acknowledge" || comments.refusing.has("reply")) return;
        const post = { conversation: root, agent: "clanker", text: "🤖: Plan is approved, working on it...", key: `ack:${plan}` };
        if (hasPosted) Effect.runSync(Effect.gen(() => comments.reply(post)));
        comments.refusing.add("reply");
      },
    });
    expect(failed.trace).toEqual(["decide", "acknowledge", "acknowledge", "acknowledge"]);
    expect(failed.end).toBe("notAcknowledged");
    comments.refusing.delete("reply");
    // The person approves again; the holder never reached Work, so its key is taken over.
    comments.personReacts({ comment: plan, emoji: "👍" });
    const holder = taskAt({ taskId: "task-yes", fields: failed.fields, at: { end: "notAcknowledged" } });
    const again = await runTask({ ...DEFAULTS, comments, agent, fields: reacted(plan), taskId: "task-thumbs-up", maybeClaims, otherTasks: () => [holder] });
    expect(again.trace).toEqual(["decide", "acknowledge", "work", "checkWork", "reportOutcome"]);
    expect(again.end).toBe("done");
    expect(agent.asked).toHaveLength(1);
    expect(comments.writes).toEqual(["reply c4", "edit c4"]);
  });

  test("a holder whose Report outcome failed after Work carried the plan out keeps the key at failed, and a later approval ends alreadyApproved", async () => {
    const { comments, root, plan } = withPlan();
    const yes = comments.addTo({ author: PERSON, text: "yes", conversation: root });
    const maybeClaims = Option.some(new KeyClaims());
    const agent = new ScriptedAgent([DONE, DONE]);
    comments.refusing.add("edit");
    const failed = await runTask({ ...DEFAULTS, comments, agent, fields: commented(yes), taskId: "task-yes", maybeClaims, retried: ["reportOutcome"] });
    expect(failed.trace).toEqual(["decide", "acknowledge", "work", "checkWork", "reportOutcome", "reportOutcome", "reportOutcome"]);
    expect(failed.end).toBe("failed");
    comments.refusing.delete("edit");
    comments.personReacts({ comment: plan, emoji: "👍" });
    const holder = taskAt({ taskId: "task-yes", fields: failed.fields, at: { end: "failed" } });
    const later = await runTask({ ...DEFAULTS, comments, agent, fields: reacted(plan), taskId: "task-thumbs-up", maybeClaims, otherTasks: () => [holder] });
    expect(later.trace).toEqual(["decide", "acknowledge"]);
    expect(later.end).toBe("alreadyApproved");
    expect(agent.asked).toHaveLength(1);
    expect(comments.writes).toEqual(["reply c4"]);
  });

  test.each([
    { name: "Done in", outcome: "🤖: Done in https://github.com/jive-sh/x/pull/3\n\nCapped Judge at two rounds." },
    { name: "I couldn't carry out the plan", outcome: "🤖: I couldn't carry out the plan: the work failed 3 times in a row" },
  ])('an acknowledgement left before the plan had a claim that says "$name" ends a new approval alreadyApproved, running nothing', async ({ outcome }) => {
    const { comments, root, plan } = withPlan();
    const yes = comments.addTo({ author: PERSON, text: "yes", conversation: root });
    // Left by work done before claims existed, or before the tasks were imported: no task holds the plan's key.
    const post = { conversation: root, agent: "clanker", text: "🤖: Plan is approved, working on it...", key: `ack:${plan}` };
    const { comment } = Effect.runSync(Effect.gen(() => comments.reply(post)));
    Effect.runSync(Effect.gen(() => comments.edit({ comment, text: outcome })));
    const agent = new ScriptedAgent([DONE]);
    const done = await runTask({ ...DEFAULTS, comments, agent, fields: commented(yes) });
    expect(done.trace).toEqual(["decide", "acknowledge"]);
    expect(done.end).toBe("alreadyApproved");
    const said = `the plan ${plan} was carried out before it had a claim, as its acknowledgement ${comment} says`;
    expect(done.notes.map(({ note }) => note)).toEqual([`approves the plan ${plan}`, said]);
    expect(agent.asked).toHaveLength(0);
    expect(comments.writes).toEqual([`reply ${comment}`, `edit ${comment}`]);
  });

  test("a third approval long after the plan was carried out ends alreadyApproved", async () => {
    const { comments, root, plan } = withPlan();
    const yes = comments.addTo({ author: PERSON, text: "yes", conversation: root });
    const maybeClaims = Option.some(new KeyClaims());
    const agent = new ScriptedAgent([DONE]);
    const first = await runTask({ ...DEFAULTS, comments, agent, fields: commented(yes), taskId: "task-yes", maybeClaims });
    comments.personReacts({ comment: plan, emoji: "👍" });
    const done = taskAt({ taskId: "task-yes", fields: first.fields, at: { end: "done" } });
    const second = await runTask({ ...DEFAULTS, comments, agent, fields: reacted(plan), taskId: "task-thumbs-up", maybeClaims, otherTasks: () => [done] });
    const already = taskAt({ taskId: "task-thumbs-up", fields: second.fields, at: { end: "alreadyApproved" } });
    // The same yes, delivered again long after both ended.
    const third = await runTask({ ...DEFAULTS, comments, agent, fields: commented(yes), taskId: "task-third", maybeClaims, otherTasks: () => [done, already] });
    expect([first.end, second.end, third.end]).toEqual(["done", "alreadyApproved", "alreadyApproved"]);
    expect(third.notes.map(({ note }) => note)).toEqual([`approves the plan ${plan}`, `the plan ${plan} was taken up by task task-yes`]);
    expect(agent.asked).toHaveLength(1);
    expect(comments.writes).toEqual(["reply c4", "edit c4"]);
  });

  test("an approval of another plan in Acknowledge holds no acknowledgement up", async () => {
    const { comments, root } = withPlan();
    const yes = comments.addTo({ author: PERSON, text: "yes", conversation: root });
    const claims = new KeyClaims();
    claims.holders.set("ack:c9", "task-elsewhere");
    const elsewhere = taskAt({ taskId: "task-elsewhere", fields: { plan: "c9" }, at: { step: "acknowledge" } });
    const agent = new ScriptedAgent([DONE]);
    const done = await runTask({ ...DEFAULTS, comments, agent, fields: commented(yes), maybeClaims: Option.some(claims), otherTasks: () => [elsewhere] });
    expect(done.end).toBe("done");
    expect(comments.writes).toEqual(["reply c4", "edit c4"]);
  });

  /** What a provider answers when a run fails: a key, a tag, a local path, and a stack trace after the first line. */
  const FAILURE = "refused token=sk-abc123 for @clanker at /home/runner/work/agent.ts:12\n    at run (/home/runner/work/agent.ts:12:7)";
  const SAID = "the agent run failed: refused token=[hidden] for clanker at [a local path]";

  test.each([
    { name: "once", maybeRunTwice: Option.none() },
    { name: "twice, as a run whose report was lost is run again", maybeRunTwice: Option.some("reportOutcome") },
  ])("when Work fails three times, Report outcome, run $name, says why in the one acknowledgement and the task ends workStopped", async ({ maybeRunTwice }) => {
    const { comments, root } = withPlan();
    const yes = comments.addTo({ author: PERSON, text: "yes", conversation: root });
    const agent = new ScriptedAgent([], Option.some(FAILURE));
    const done = await runTask({ ...DEFAULTS, comments, agent, fields: commented(yes), retried: ["work"], maybeRunTwice });
    expect(done.trace).toEqual(["decide", "acknowledge", "work", "work", "work", "reportOutcome"]);
    expect(done.end).toBe("workStopped");
    const text = comments.find("c4").text;
    expect(text).toStartWith("🤖: I couldn't carry out the plan: the work failed 3 times in a row; the last time: ");
    expect(text).toEndWith(SAID);
    for (const hidden of ["sk-abc123", "/home/runner", "\n", "@clanker"]) expect(text).not.toContain(hidden);
    // The same post, edited once per run of Report outcome, with the same words each time.
    const edits = Option.isSome(maybeRunTwice) ? ["edit c4", "edit c4"] : ["edit c4"];
    expect(comments.writes).toEqual(["reply c4", ...edits]);
    expect(comments.comments.filter((comment) => comment.author.kind === "agent")).toHaveLength(2);
  });

  test("when Check work sends a report back and Work then fails three times, the acknowledgement says Work's failure", async () => {
    const { comments, root } = withPlan();
    const yes = comments.addTo({ author: PERSON, text: "yes", conversation: root });
    const agent = new ScriptedAgent([reportJson("Did it.", "not a link")], Option.some(FAILURE));
    const done = await runTask({ ...DEFAULTS, comments, agent, fields: commented(yes), retried: ["work"] });
    expect(done.trace).toEqual(["decide", "acknowledge", "work", "checkWork", "work", "work", "work", "reportOutcome"]);
    expect(done.end).toBe("workStopped");
    expect(comments.find("c4").text).toEndWith(SAID);
  });

  test("a report that fails Check work three times stops the work, and the acknowledgement says why", async () => {
    const { comments, root } = withPlan();
    const yes = comments.addTo({ author: PERSON, text: "yes", conversation: root });
    const agent = new ScriptedAgent([reportJson("Did it.", "not a link")]);
    const done = await runTask({ ...DEFAULTS, comments, agent, fields: commented(yes) });
    expect(done.trace).toEqual(["decide", "acknowledge", "work", "checkWork", "work", "checkWork", "work", "checkWork", "reportOutcome"]);
    expect(done.end).toBe("workStopped");
    expect(askedOf(agent, 1).prompt).toContain("Your earlier reports were sent back:\n- the link is not one https address");
    expect(comments.find("c4").text).toBe("🤖: I couldn't carry out the plan: the link is not one https address where a person sees the work");
  });

  test("a 👍 on a plan a newer plan replaced approves nothing", async () => {
    const { comments, root, plan } = withPlan();
    comments.addTo({ author: CLANKER, text: "🤖: **Plan**\n\n1. Cap it at three.", conversation: root });
    comments.personReacts({ comment: plan, emoji: "👍" });
    const agent = new ScriptedAgent([DONE]);
    const done = await runTask({ ...DEFAULTS, comments, agent, fields: reacted(plan) });
    expect(done.trace).toEqual(["decide"]);
    expect(done.end).toBe("ignored");
    expect(agent.asked).toHaveLength(0);
    expect(comments.writes).toEqual([]);
  });

  test("a report whose link has no host is sent back, and after three the acknowledgement says why the work stopped", async () => {
    const { comments, root } = withPlan();
    const yes = comments.addTo({ author: PERSON, text: "yes", conversation: root });
    const agent = new ScriptedAgent([reportJson("Capped Judge at two rounds.", "https:///jive-sh/x/pull/3")]);
    const done = await runTask({ ...DEFAULTS, comments, agent, fields: commented(yes) });
    expect(done.trace).toEqual(["decide", "acknowledge", "work", "checkWork", "work", "checkWork", "work", "checkWork", "reportOutcome"]);
    expect(done.end).toBe("workStopped");
    expect(comments.writes).toEqual(["reply c4", "edit c4"]);
    expect(comments.find("c4").text).toBe("🤖: I couldn't carry out the plan: the link is not one https address where a person sees the work");
  });

  test('a "yes" with no plan before it is a comment for the agent', async () => {
    const comments = new FakeComments();
    const yes = comments.add({ author: PERSON, text: "yes" });
    const done = await runTask({ ...DEFAULTS, comments, agent: new ScriptedAgent([answerJson("Yes to what?")]), fields: commented(yes) });
    expect(done.end).toBe("answered");
  });

  const NOT_APPROVALS = ["no", "yes, but cap it at three", "Why two?", "@clanker looks good", "> yes", "@clankeryes", "not approved", "```\nyes\n```"];
  test.each(NOT_APPROVALS)("a reply of %j to a plan approves nothing", async (text) => {
    const { comments, root } = withPlan();
    const reply = comments.addTo({ author: PERSON, text, conversation: root });
    const agent = new ScriptedAgent([planJson("1. Cap it at three.")]);
    const done = await runTask({ ...DEFAULTS, comments, agent, fields: commented(reply) });
    expect(done.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "checkStyle", "postReply"]);
    expect(done.fields).toMatchObject({ posted: "c4" });
    expect(comments.find("c4").text).toStartWith("🤖: **Plan**");
  });

  test('a "yes" after a newer answer, or in another conversation, approves no plan', async () => {
    const { comments, root } = withPlan();
    comments.addTo({ author: CLANKER, text: "🤖: It runs twice.", conversation: root });
    for (const yes of [comments.addTo({ author: PERSON, text: "yes", conversation: root }), comments.add({ author: PERSON, text: "yes" })]) {
      const done = await runTask({ ...DEFAULTS, comments, agent: new ScriptedAgent([answerJson("Yes to what?")]), fields: commented(yes) });
      expect(done.trace).not.toContain("work");
      expect(done.end).toBe("answered");
    }
  });
});

describe("Check reply, the verifier", () => {
  test("a draft sent back goes to Answer again with why, and a good second draft is posted", async () => {
    const comments = new FakeComments();
    const asked = comments.add({ author: PERSON, text: "Why?" });
    const agent = new ScriptedAgent(["no json here", answerJson("Because of the cap.")]);
    const done = await runTask({ ...DEFAULTS, comments, agent, fields: commented(asked) });
    expect(done.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "answer", "checkReply", "checkStyle", "postReply"]);
    expect(done.end).toBe("answered");
    // Only why it was sent back: not what Answer itself noted.
    expect(askedOf(agent, 1).prompt).toEndWith(
      'Your earlier drafts were sent back:\n- the reply was not one JSON object {"kind": "answer" | "plan", "text": "..."}',
    );
  });

  test("after three bad drafts the comment is left unanswered, with its 👀 still on to say so", async () => {
    const comments = new FakeComments();
    const asked = comments.add({ author: PERSON, text: "Why?" });
    const agent = new ScriptedAgent([answerJson("ask @clanker again")]);
    const done = await runTask({ ...DEFAULTS, comments, agent, fields: commented(asked) });
    expect(done.end).toBe("unanswered");
    expect(agent.asked).toHaveLength(3);
    expect(comments.writes).toEqual([`react 👀 ${asked}`]);
    expect(done.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "answer", "checkReply", "answer", "checkReply"]);
    expect(done.notes.slice(-1).map(({ note }) => note)).toEqual(["ended givenUp: line step.checkReply.again>step.answer reached its limit"]);
  });
});

describe("Check style, the style guide", () => {
  const ESSAY = "- Judge runs once per round. It reads the draft. Then it scores it.";
  const SHORT = "- Judge runs once per round, [as its step says](https://jive.sh/judge).";

  test("a missing classifier selection never calls a default resource", async () => {
    const comments = new FakeComments();
    const comment = comments.add({ author: PERSON, text: "Why?" });
    const judge = new ScriptedJev();
    const { runnableSteps } = commentAnswering;
    const checkStyle = { ...Option.getOrThrow(Record.get(runnableSteps, "checkStyle")), maybeModelGroup: Option.none() };
    const workflow = { ...commentAnswering, runnableSteps: { ...runnableSteps, checkStyle } };
    const run = runTask({ ...RUN_DEFAULTS, workflow, comments, jev: judge, agent: new ScriptedAgent([answerJson(SHORT)]), fields: commented(comment) });
    await expect(run).rejects.toBe("Check style requires a selected classifier");
    expect(judge.asked).toEqual([]);
    expect(comments.writes).toEqual([`react 👀 ${comment}`]);
  });

  test("a draft that misses the guide goes back to Answer with a reason per failure, and the draft that meets it is posted", async () => {
    const comments = new FakeComments();
    const asked = comments.add({ author: PERSON, text: "Why does Judge run twice?" });
    const agent = new ScriptedAgent([answerJson(ESSAY), answerJson(SHORT)]);
    const judge = new ScriptedJev([{ bullet1_need: "mechanics" }, {}]);
    const done = await runTask({ ...DEFAULTS, comments, agent, jev: judge, fields: commented(asked) });
    expect(done.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "checkStyle", "answer", "checkReply", "checkStyle", "postReply"]);
    expect(done.end).toBe("answered");
    expect(askedOf(agent, 1).prompt).toContain(
      'Your earlier drafts were sent back:\n- a bullet holds at most 2 sentences; this one holds 3: "Judge runs once per round. It reads the draft. Then it scores it."; ' +
        'Bullet 1 ("Judge runs once per round. It reads the draft. Then it score…"): explains mechanics they don\'t need to approve: keep only the change',
    );
    expect(comments.find("c2").text).toBe(`🤖: ${SHORT}`);
    // Jev was asked about the draft's text, every question of the reply in one request.
    expect(askedOf(judge, 1).state).toEqual({ reply: SHORT });
    expect(Object.keys(askedOf(judge, 1).questions)).toEqual(["bullet1_need", "bullet1_plain", "bullet1_links", "reply_short"]);
    // As the organization's classifier takes them: each criterion is its text.
    expect(askedOf(judge, 1).questions).toHaveProperty("reply_short", {
      type: "choice",
      instructions: "Does any part of this reply repeat another, or could a part be dropped without the person losing anything they need?",
      criteria: {
        short: "No: each part says something the others do not, and the person needs each one.",
        longer: "Yes: two parts say the same thing, or a part adds nothing the person needs.",
      },
    });
  });

  test("after three drafts that miss the guide nothing is posted, and the notes say why", async () => {
    const comments = new FakeComments();
    const asked = comments.add({ author: PERSON, text: "Why?" });
    const agent = new ScriptedAgent([answerJson(SHORT)]);
    const done = await runTask({ ...DEFAULTS, comments, agent, jev: new ScriptedJev([{ reply_short: "longer" }]), fields: commented(asked) });
    expect(done.trace).toEqual([
      "decide",
      "markSeen",
      "answer",
      "checkReply",
      "checkStyle",
      "answer",
      "checkReply",
      "checkStyle",
      "answer",
      "checkReply",
      "checkStyle",
    ]);
    expect(done.end).toBe("unanswered");
    expect(comments.writes).toEqual([`react 👀 ${asked}`]);
    expect(done.notes.slice(-2).map((note) => note.note)).toEqual([
      "The reply as a whole could say the same in fewer words: merge or cut parts",
      "ended givenUp: line step.checkStyle.again>step.answer reached its limit",
    ]);
  });
});
