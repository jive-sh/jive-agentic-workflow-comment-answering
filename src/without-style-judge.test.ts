/**
 * The definition an organization installs, whose steps are the code of 0.4.0 but for Decide, Acknowledge and Check work,
 * which run today's, under the worker that runs them: each step as
 * the platform's own `workOnce` takes it, with what the organization's server is asked and told.
 */
import { describe, expect, test } from "bun:test";
import { AgentRunner, FileStore, type Tasks } from "@jive-sh/workflow-platform";
import {
  type CompleteInput,
  findWorkflow,
  type IWorkflowPlatformClient,
  PlatformCallFailed,
  type TakenStep,
  WORKER_DEFAULTS,
  WorkflowPlatformClient,
  workOnce,
} from "@jive-sh/workflow-platform/worker/index.ts";
import { Effect, Option, pipe, Record } from "effect";
import { commentAnswering as original } from "./generated/v04/generated/workflows";
import { commentAnswering } from "./generated/workflows";
import { FakeComments, MemoryFiles, ScriptedAgent } from "./testing/harness";
import { withoutStyleJudge } from "./without-style-judge";

type FindInput = Parameters<IWorkflowPlatformClient["findTasks"]>[0];
type ClaimInput = Parameters<IWorkflowPlatformClient["claimKey"]>[0];

/** An organization's server with one task to take. It records what a run reports, and what it asks about other tasks. */
class Organization implements IWorkflowPlatformClient {
  readonly completed: Array<CompleteInput> = [];
  readonly failures: Array<string> = [];
  readonly asked: Array<FindInput> = [];
  readonly claimed: Array<ClaimInput> = [];
  constructor(
    private readonly taken: TakenStep,
    private readonly comments: FakeComments,
    private readonly others: ReadonlyArray<string>,
    private readonly othersAt: Tasks.TaskPlace,
  ) {}
  *budgets() {
    return Option.none();
  }
  *takeNext() {
    return Option.some(this.taken);
  }
  *complete(input: CompleteInput) {
    this.completed.push(input);
    return Option.none();
  }
  *fail(input: { readonly error: string }) {
    this.failures.push(input.error);
  }
  *heartbeat() {
    return Option.none();
  }
  *findTasks(input: FindInput) {
    this.asked.push(input);
    return this.others.map((taskId): Tasks.FoundTask => ({ taskId, workflow: "commentAnswering", fields: {}, files: [], notes: [], at: this.othersAt }));
  }
  /** Refuses every claim, as the server refuses one to a step of 0.4.0, whose access writes no tasks. */
  *claimKey(input: ClaimInput): Effect.fn.Return<Tasks.KeyClaim, PlatformCallFailed> {
    this.claimed.push(input);
    return yield* Effect.fail(new PlatformCallFailed({ call: "claimKey", cause: `step ${this.taken.step} may not write tasks of commentAnswering` }));
  }
  heartbeatTarget() {
    return Option.none();
  }
  commentCalls() {
    const { comments } = this;
    return Option.some({
      get: (input: { readonly comment: string }) => comments.get(input),
      react: (input: Parameters<FakeComments["react"]>[0]) => comments.react(input),
      *reply(input: Parameters<FakeComments["reply"]>[0]) {
        return yield* Effect.mapError(
          Effect.gen(() => comments.reply(input)),
          (cause) => new PlatformCallFailed({ call: "commentReply", cause }),
        );
      },
      *edit(input: Parameters<FakeComments["edit"]>[0]) {
        yield* Effect.mapError(
          Effect.gen(() => comments.edit(input)),
          (cause) => new PlatformCallFailed({ call: "commentEdit", cause }),
        );
      },
    });
  }
  resourceCalls() {
    return Option.none();
  }
}

const installed = withoutStyleJudge(commentAnswering.graph);
const PERSON = { kind: "person", account: "member" } as const;
const NEW = { source: "workflow-diagram", comment: "c1", event: "comment" };
const LINK = "https://example.org/change";

interface Turn {
  readonly step: string;
  readonly task: Pick<TakenStep["task"], "fields" | "files" | "notes">;
  readonly comments: FakeComments;
  readonly agent: ScriptedAgent;
  readonly files: MemoryFiles;
  readonly others: ReadonlyArray<string>;
  /** Where each of `others` is. */
  readonly othersAt: Tasks.TaskPlace;
  /** The steps the worker finds in the package. */
  readonly runnableSteps: Readonly<Record<string, object>>;
}
const turnDefaults = () => ({
  task: { fields: NEW, files: [], notes: [] },
  comments: new FakeComments(),
  agent: new ScriptedAgent([]),
  files: new MemoryFiles(),
  others: [],
  othersAt: { step: "work" },
  runnableSteps: installed.runnableSteps,
});

/** Has a worker take one task at one step, and answers with the server it reported to. */
const work = async ({ step, task, comments, agent, files, others, othersAt, runnableSteps }: Turn) => {
  const taken: TakenStep = {
    run: "run1",
    workflow: installed.name,
    step,
    task: { id: "task1", ...task },
    maybeLastFingerprint: Option.none(),
    maybeModelResource: Option.none(),
    maybeModelChoice: Option.none(),
    maybeAffinityBranch: Option.none(),
    maybeResources: Option.none(),
  };
  const organization = new Organization(taken, comments, others, othersAt);
  // As a machine finds it in the package's module, whose types nobody has seen.
  const workflow = Option.getOrThrow(findWorkflow({ exports: { installed: { ...installed, runnableSteps } }, workflow: installed.name }));
  await Effect.runPromise(
    pipe(
      Effect.gen(() => workOnce({ ...WORKER_DEFAULTS, worker: "w", workflows: [workflow], leaseMs: 60_000 })),
      Effect.provideService(WorkflowPlatformClient, organization),
      Effect.provideService(FileStore.FileStore, files),
      Effect.provideService(AgentRunner.AgentRunner, agent),
    ),
  );
  return organization;
};

/** Takes one task through `steps` in turn, each with what the ones before it stored. Answers with each end state and the last fields. */
const walk = async (input: Omit<Turn, "step"> & { readonly steps: ReadonlyArray<string> }) => {
  const ends: Array<string> = [];
  const notes: Array<string> = [];
  let task = input.task;
  for (const step of input.steps) {
    const { completed, failures } = await work({ ...input, step, task });
    expect(failures).toEqual([]);
    for (const done of completed) {
      ends.push(`${step}: ${done.endState}`);
      notes.push(...Option.toArray(Option.fromUndefinedOr(done.note)));
      task = {
        fields: Option.getOrElse(Option.fromUndefinedOr(done.fields), () => task.fields),
        files: Option.getOrElse(Option.fromUndefinedOr(done.files), () => task.files),
        notes: task.notes,
      };
    }
  }
  return { ends, notes, fields: task.fields };
};

test("a worker of today runs all nine steps of 0.4.0, and stores what 0.4.0 stored", async () => {
  const comments = new FakeComments();
  comments.add({ author: PERSON, text: "Change the limit." });
  const planned = await walk({
    ...turnDefaults(),
    comments,
    agent: new ScriptedAgent([JSON.stringify({ kind: "plan", text: "Change the limit." })]),
    steps: ["decide", "markSeen", "answer", "checkReply", "postReply"],
  });
  expect(planned.ends).toEqual(["decide: forAgent", "markSeen: seen", "answer: drafted", "checkReply: ok", "postReply: planned"]);
  expect(JSON.stringify(planned.fields)).toBe(
    '{"source":"workflow-diagram","comment":"c1","event":"comment","replyKind":"plan","posted":"c2","plan":null,"acknowledgement":null,"workResult":null,"workProblems":null}',
  );

  comments.personReacts({ comment: "c2", emoji: "👍" });
  const worker = new ScriptedAgent([JSON.stringify({ summary: "Changed the limit.", link: LINK })]);
  const approval = { source: "workflow-diagram", comment: "c2", event: "reaction" };
  const worked = await walk({
    ...turnDefaults(),
    task: { fields: approval, files: [], notes: [] },
    comments,
    agent: worker,
    steps: ["decide", "acknowledge", "work", "checkWork", "reportOutcome"],
  });
  expect(worked.ends).toEqual(["decide: approves", "acknowledge: acknowledged", "work: worked", "checkWork: ok", "reportOutcome: done"]);
  expect(JSON.stringify(worked.fields)).toBe(
    '{"source":"workflow-diagram","comment":"c2","event":"reaction","replyKind":null,"posted":null,"plan":"c2","acknowledgement":"c3","workResult":"done","workProblems":null}',
  );
  expect(planned.notes).toEqual(["drafted by scripted", "posted c2"]);
  expect(worked.notes).toEqual(["approves the plan c2", "acknowledged the plan c2 with c3", "worked by scripted", `done in ${LINK}`]);
  expect(comments.writes).toEqual(["react 👀 c1", "reply c2", "unreact 👀 c1", "reply c3", "edit c3"]);
  expect(comments.find("c3").text).toBe(`🤖: Done in ${LINK}\n\nChanged the limit.`);
  // The agent gets its instructions, the graph and its tools under today's names.
  expect(worker.asked).toEqual([
    {
      prompt: expect.stringContaining("The approved plan is [c2]. Carry it out."),
      files: [],
      maybeInstructions: Option.some(expect.stringContaining("Carry out exactly the approved plan")),
      maybeCached: Option.some(expect.stringContaining('"name":"skillRefinement"')),
      tools: { kind: "working", folder: ".", maxTurns: 50, mayWrite: ["**"] },
    },
  ]);
});

describe("what a step of 0.4.0 may do", () => {
  /** A plan whose approval was acknowledged before. */
  const acknowledged = () => {
    const comments = new FakeComments();
    const conversation = comments.add({ author: PERSON, text: "Change the limit." });
    comments.addTo({ author: { kind: "agent", agent: "clanker", workflow: "commentAnswering", run: "r" }, text: "🤖: **Plan**\n\nChange it.", conversation });
    Effect.runSync(Effect.gen(() => comments.reply({ conversation, agent: "clanker", text: "🤖: Plan is approved, working on it...", key: "ack:c2" })));
    return comments;
  };
  const approved = { fields: { ...NEW, comment: "c2", event: "reaction", plan: "c2" }, files: [], notes: [] };

  test.each([
    { name: "another task took up isn't worked on again", others: ["task1", "task2"], othersAt: { step: "work" }, end: "alreadyApproved" },
    // An owner's move by hand puts a task in its step's manual-entry queue (platform 7.3.0), which 0.4.0 has no place for.
    { name: "a task moved to Work by hand took up isn't worked on again", others: ["task1", "task2"], othersAt: { manual: "work" }, end: "alreadyApproved" },
    { name: "this task took up itself goes on", others: ["task1"], othersAt: { step: "work" }, end: "acknowledged" },
  ])("a plan that $name", async ({ others, othersAt, end }) => {
    const organization = await work({ ...turnDefaults(), step: "acknowledge", task: approved, comments: acknowledged(), others, othersAt });
    expect(organization.failures).toEqual([]);
    expect(organization.completed.map(({ endState }) => endState)).toEqual([end]);
    // Asked as this run, which the server checks against the tasks the step may read: who may still be taking the plan
    // up, then who took it.
    const asked = { workflow: "commentAnswering", run: "run1", in: "commentAnswering", limit: 10 };
    expect(organization.asked).toEqual([
      { ...asked, where: { plan: "c2" }, at: { step: "acknowledge" } },
      { ...asked, where: { plan: "c2" }, at: { inFrontOf: "acknowledge" } },
      { ...asked, where: { plan: "c2", acknowledgement: "c3" } },
    ]);
    // 0.4.0's grants let Acknowledge claim no key, so it searches instead.
    expect(organization.claimed).toEqual([]);
  });

  test.each([
    { text: "yes", end: "approves", maybePlan: Option.some("c2") },
    { text: "@clankeryes", end: "forAgent", maybePlan: Option.none() },
    { text: "not approved", end: "forAgent", maybePlan: Option.none() },
  ])("Decide takes today's approval rule: a reply of $text to a plan ends $end", async ({ text, end, maybePlan }) => {
    const comments = new FakeComments();
    const conversation = comments.add({ author: PERSON, text: "Change the limit." });
    comments.addTo({ author: { kind: "agent", agent: "clanker", workflow: "commentAnswering", run: "r" }, text: "🤖: **Plan**\n\nChange it.", conversation });
    const reply = comments.addTo({ author: PERSON, text, conversation });
    const organization = await work({ ...turnDefaults(), step: "decide", task: { fields: { ...NEW, comment: reply }, files: [], notes: [] }, comments });
    expect(organization.failures).toEqual([]);
    expect(organization.completed).toMatchObject([{ endState: end }]);
    // What 0.4.0 stores: the plan as its id, only when Decide found one.
    const done = Option.getOrThrow(Option.fromUndefinedOr(organization.completed[0]));
    const maybeStored = pipe(
      Option.fromUndefinedOr(done.fields),
      Option.flatMap((fields) => Record.get(fields, "plan")),
    );
    expect(maybeStored).toEqual(maybePlan);
  });

  test("Check work takes today's link rule: a link with no host is sent back, stored as 0.4.0 stores it", async () => {
    const files = new MemoryFiles();
    const report = JSON.stringify({ summary: "Changed the limit.", link: "https:///jive-sh/x/pull/3" });
    const written = await Effect.runPromise(Effect.gen(() => files.write({ name: "work.json", bytes: new TextEncoder().encode(report) })));
    const task = { fields: { ...approved.fields, acknowledgement: "c3" }, files: [written], notes: [] };
    const organization = await work({ ...turnDefaults(), step: "checkWork", task, comments: acknowledged(), files });
    const why = "the link is not one https address where a person sees the work";
    expect(organization.failures).toEqual([]);
    expect(organization.completed).toMatchObject([{ endState: "again", note: why }]);
    const done = Option.getOrThrow(Option.fromUndefinedOr(organization.completed[0]));
    expect(Option.getOrThrow(Option.fromUndefinedOr(done.fields))).toMatchObject({ workResult: "failed", workProblems: why });
  });

  test.each([
    { step: "markSeen", service: "WorkflowComments" },
    { step: "answer", service: "AgentRunner" },
    { step: "checkReply", service: "FileStore" },
    { step: "acknowledge", service: "Tasks" },
  ])("$step reaches $service only because it declares it", async ({ step, service }) => {
    const comments = acknowledged();
    const files = new MemoryFiles();
    const draft = await Effect.runPromise(
      Effect.gen(() => files.write({ name: "reply.json", bytes: new TextEncoder().encode('{"kind":"answer","text":"Once."}') })),
    );
    const agent = new ScriptedAgent(['{"kind":"answer","text":"Once."}']);
    const turn = { ...turnDefaults(), step, task: { ...approved, files: [draft] }, comments, files, agent, others: ["task1"] };
    expect(await work(turn)).toMatchObject({ failures: [], completed: [{ workflow: "commentAnswering" }] });

    const declared = Option.getOrThrow(Record.get(installed.runnableSteps, step));
    const access = {
      ...declared.access,
      services: declared.access.services.filter(({ key }) => !key.endsWith(service)),
      tasks: service === "Tasks" ? { read: [], write: [] } : declared.access.tasks,
    };
    expect(access).not.toEqual(declared.access);
    const refused = await work({ ...turn, runnableSteps: { ...installed.runnableSteps, [step]: { ...declared, access } } });
    expect(refused.completed).toEqual([]);
    expect(refused.failures).toEqual([expect.stringMatching(new RegExp(`Service not found: .*${service}`))]);
  });
});

test("the worker refuses a step of 0.4.0 as npm has it, before its code starts", async () => {
  const comments = new FakeComments();
  comments.add({ author: PERSON, text: "Why?" });
  const { completed, failures } = await work({ ...turnDefaults(), step: "markSeen", comments, runnableSteps: original.runnableSteps });
  expect(completed).toEqual([]);
  expect(failures).toEqual([expect.stringContaining("which this version can't run: rebuild")]);
  expect(comments.writes).toEqual([]);
});
