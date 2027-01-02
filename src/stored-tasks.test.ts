/**
 * Each step on a task as an organization has it stored. A task can wait at any step while the organization installs a new
 * version, so what is stored is pinned here as text: the fields 0.7.1 wrote, and the fields each step writes in turn.
 */
import { describe, expect, test } from "bun:test";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import { commentAnswering } from "./generated/workflows";
import { STYLE_JUDGE } from "./steps/shared";
import { FakeComments, FakePullRequests, KeyClaims, MemoryFiles, runStep, ScriptedAgent, ScriptedJev } from "./testing/harness";

const PERSON = { kind: "person", account: "member" } as const;
const CLANKER = { kind: "agent", agent: "clanker", workflow: "commentAnswering", run: "r" } as const;
const LINK = "https://github.com/jive-sh/x/pull/3";
/** What Report outcome says of work that stopped with no reason stored, which it doesn't invent. */
const NO_REASON = "stopped: the work failed 3 times in a row, and no reason was stored that I can show; task task-1 of Comment answering has the details";

/** The conversation the stored tasks are about: c1 asks for a change, c2 is its plan and c3 approves it. */
const conversation = () => {
  const comments = new FakeComments();
  const root = comments.add({ author: PERSON, text: "Cap Judge at two rounds." });
  comments.addTo({ author: CLANKER, text: "🤖: **Plan**\n\n1. Cap it.", conversation: root });
  comments.addTo({ author: PERSON, text: "yes", conversation: root });
  return comments;
};
/** The same once c4 acknowledged the approval. */
const acknowledged = () => {
  const comments = conversation();
  comments.addTo({ author: CLANKER, text: "🤖: Plan is approved, working on it...", conversation: "c1" });
  return comments;
};

const decodeFields = Schema.decodeSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)));

interface Stored {
  readonly step: string;
  readonly comments: FakeComments;
  /** The task's fields, as JSON. */
  readonly fields: string;
  /** The text of each file the task holds, by name. */
  readonly files: Readonly<Record<string, string>>;
  readonly agent: ScriptedAgent;
}
const DEFAULTS = { files: {}, agent: new ScriptedAgent([]) };

const runStored = async ({ step, comments, fields, files, agent }: Stored) => {
  const store = new MemoryFiles();
  const stored = await Effect.runPromise(
    Effect.forEach(Object.entries(files), ([name, text]) => Effect.gen(() => store.write({ name, bytes: new TextEncoder().encode(text) }))),
  );
  const maybeModelChoice = Option.liftPredicate({ resource: STYLE_JUDGE, model: "jev-latest", connector: "TypeSafe" }, () => step === "checkStyle");
  return Effect.runPromiseExit(
    runStep({
      workflow: commentAnswering,
      organization: {
        comments,
        agent,
        jev: new ScriptedJev(),
        files: store,
        gitHost: new FakePullRequests(),
        maybeDocument: Option.none(),
        otherTasks: () => [],
        claims: new KeyClaims(),
      },
      taskId: "task-1",
      step,
      task: { fields: decodeFields(fields), files: stored, notes: [] },
      maybeModelChoice,
    }),
  );
};

/** A task as the organization creates it for a comment. */
const NEW = '{"source":"workflow-diagram","comment":"c1","event":"comment"}';
const NEW_APPROVAL = '{"source":"workflow-diagram","comment":"c3","event":"comment"}';
/** A task some step has written to holds every field, null until a step sets it. */
const written = (input: { readonly comment: string; readonly rest: string }) =>
  `{"source":"workflow-diagram","comment":"${input.comment}","event":"comment",${input.rest}}`;
const APPROVED = written({ comment: "c3", rest: '"replyKind":null,"posted":null,"plan":"c2","acknowledgement":null,"workResult":null,"workProblems":null' });
const WORKING = written({ comment: "c3", rest: '"replyKind":null,"posted":null,"plan":"c2","acknowledgement":"c4","workResult":null,"workProblems":null' });
const SENT_BACK = written({
  comment: "c3",
  rest: '"replyKind":null,"posted":null,"plan":"c2","acknowledgement":"c4","workResult":"failed","workProblems":"no link"',
});
const WORKED = written({ comment: "c3", rest: '"replyKind":null,"posted":null,"plan":"c2","acknowledgement":"c4","workResult":"done","workProblems":null' });
const CHECKED = written({ comment: "c1", rest: '"replyKind":"answer","posted":null,"plan":null,"acknowledgement":null,"workResult":null,"workProblems":null' });

const answer = '{"kind":"answer","text":"It runs once."}';
const plan = '{"kind":"plan","text":"1. Cap it."}';
const report = JSON.stringify({ summary: "Capped it.", link: LINK });

describe("a stored task", () => {
  test.each<{
    readonly name: string;
    readonly step: string;
    readonly comments: () => FakeComments;
    readonly fields: string;
    readonly files: Stored["files"];
    readonly outputs: ReadonlyArray<string>;
    readonly endState: string;
    readonly note: Option.Option<string>;
    readonly after: string;
    readonly writes: ReadonlyArray<string>;
  }>([
    {
      name: "a new comment",
      step: "decide",
      comments: conversation,
      fields: NEW,
      files: {},
      outputs: [],
      endState: "forAgent",
      note: Option.none(),
      after: NEW,
      writes: [],
    },
    {
      name: "a new approval",
      step: "decide",
      comments: conversation,
      fields: NEW_APPROVAL,
      files: {},
      outputs: [],
      endState: "approves",
      note: Option.some("approves the plan c2"),
      after: APPROVED,
      writes: [],
    },
    {
      name: "a comment for the agent",
      step: "markSeen",
      comments: conversation,
      fields: NEW,
      files: {},
      outputs: [],
      endState: "seen",
      note: Option.none(),
      after: NEW,
      writes: ["react 👀 c1"],
    },
    {
      name: "a seen comment",
      step: "answer",
      comments: conversation,
      fields: NEW,
      files: {},
      outputs: [answer],
      endState: "drafted",
      note: Option.some("drafted by scripted"),
      after: NEW,
      writes: [],
    },
    {
      name: "a draft",
      step: "checkReply",
      comments: conversation,
      fields: NEW,
      files: { "reply.json": answer },
      outputs: [],
      endState: "ok",
      note: Option.none(),
      after: CHECKED,
      writes: [],
    },
    {
      name: "a draft that isn't JSON",
      step: "checkReply",
      comments: conversation,
      fields: NEW,
      files: { "reply.json": "hello" },
      outputs: [],
      endState: "again",
      note: Option.some('the reply was not one JSON object {"kind": "answer" | "plan", "text": "..."}'),
      after: NEW,
      writes: [],
    },
    {
      name: "a checked draft",
      step: "checkStyle",
      comments: conversation,
      fields: CHECKED,
      files: { "reply.json": answer },
      outputs: [],
      endState: "ok",
      note: Option.none(),
      after: CHECKED,
      writes: [],
    },
    {
      name: "a verified answer",
      step: "postReply",
      comments: conversation,
      fields: CHECKED,
      files: { "reply.json": answer },
      outputs: [],
      endState: "answered",
      note: Option.some("posted c4"),
      after: CHECKED.replace('"posted":null', '"posted":"c4"'),
      writes: ["reply c4"],
    },
    {
      name: "a verified plan",
      step: "postReply",
      comments: conversation,
      fields: CHECKED.replace('"answer"', '"plan"'),
      files: { "reply.json": plan },
      outputs: [],
      endState: "planned",
      note: Option.some("posted c4"),
      after: CHECKED.replace('"answer"', '"plan"').replace('"posted":null', '"posted":"c4"'),
      writes: ["reply c4"],
    },
    {
      name: "an approved plan",
      step: "acknowledge",
      comments: conversation,
      fields: APPROVED,
      files: {},
      outputs: [],
      endState: "acknowledged",
      note: Option.some("acknowledged the plan c2 with c4"),
      after: WORKING,
      writes: ["reply c4"],
    },
    {
      name: "an acknowledged plan",
      step: "work",
      comments: acknowledged,
      fields: WORKING,
      files: {},
      outputs: [report],
      endState: "worked",
      note: Option.some("worked by scripted"),
      after: WORKING,
      writes: [],
    },
    {
      name: "a first report",
      step: "checkWork",
      comments: acknowledged,
      fields: WORKING,
      files: { "work.json": report },
      outputs: [],
      endState: "ok",
      note: Option.none(),
      after: WORKED,
      writes: [],
    },
    {
      name: "a report after one that was sent back",
      step: "checkWork",
      comments: acknowledged,
      fields: SENT_BACK,
      files: { "work.json": report },
      outputs: [],
      endState: "ok",
      note: Option.none(),
      after: WORKED,
      writes: [],
    },
    {
      name: "a report with no link",
      step: "checkWork",
      comments: acknowledged,
      fields: WORKING,
      files: { "work.json": '{"summary":"Did it.","link":""}' },
      outputs: [],
      endState: "again",
      note: Option.some("the link is not one https address where a person sees the work"),
      after: SENT_BACK.replace("no link", "the link is not one https address where a person sees the work"),
      writes: [],
    },
    {
      name: "work that passed",
      step: "reportOutcome",
      comments: acknowledged,
      fields: WORKED,
      files: { "work.json": report },
      outputs: [],
      endState: "done",
      note: Option.some(`done in ${LINK}`),
      after: WORKED,
      writes: ["edit c4"],
    },
    {
      name: "work that was given up",
      step: "reportOutcome",
      comments: acknowledged,
      fields: SENT_BACK,
      files: { "work.json": report },
      outputs: [],
      endState: "stopped",
      note: Option.some("stopped: no link"),
      after: SENT_BACK,
      writes: ["edit c4"],
    },
    {
      name: "work with no word on why it stopped",
      step: "reportOutcome",
      comments: acknowledged,
      fields: WORKING,
      files: {},
      outputs: [],
      endState: "stopped",
      note: Option.some(NO_REASON),
      after: WORKING,
      writes: ["edit c4"],
    },
  ])("$name at $step ends $endState, stored as 0.7.1 stores it", async ({ step, comments: before, fields, files, outputs, endState, note, after, writes }) => {
    const comments = before();
    const exit = await runStored({ step, comments, fields, files, agent: new ScriptedAgent(outputs) });
    const outcome = Exit.isSuccess(exit) ? exit.value : expect.unreachable(String(exit));
    expect({ endState: outcome.endState, note: outcome.maybeNote }).toEqual({ endState, note });
    expect(JSON.stringify(outcome.fields)).toBe(after);
    // The files a step doesn't write stay on the task.
    expect(outcome.files.map(({ name }) => name)).toEqual(expect.arrayContaining(Object.keys(files)));
    expect(comments.writes).toEqual([...writes]);
  });

  test.each<Pick<Stored, "step" | "fields"> & { readonly name: string; readonly reason: string }>([
    { name: "no plan", step: "acknowledge", fields: NEW_APPROVAL, reason: "an approval reached Acknowledge with no plan" },
    { name: "a null plan", step: "acknowledge", fields: CHECKED, reason: "an approval reached Acknowledge with no plan" },
    { name: "no plan", step: "work", fields: NEW_APPROVAL, reason: "an approval reached Work with no plan" },
    { name: "a null plan", step: "work", fields: CHECKED, reason: "an approval reached Work with no plan" },
    { name: "no acknowledgement", step: "reportOutcome", fields: NEW_APPROVAL, reason: "Report outcome has no acknowledgement to edit" },
    { name: "a null acknowledgement", step: "reportOutcome", fields: APPROVED, reason: "Report outcome has no acknowledgement to edit" },
    { name: "no draft", step: "checkReply", fields: NEW, reason: "the task has no reply.json" },
    { name: "no draft", step: "postReply", fields: CHECKED, reason: "the task has no reply.json" },
    { name: "no report", step: "checkWork", fields: WORKING, reason: "the task has no work.json" },
    { name: "no report", step: "reportOutcome", fields: WORKED, reason: "the task has no work.json" },
    { name: "a plan that is no comment ID", step: "work", fields: APPROVED.replace('"c2"', "2"), reason: "Expected string" },
    { name: "an unknown work result", step: "reportOutcome", fields: WORKED.replace('"done"', '"maybe"'), reason: "Expected" },
  ])("$step fails on a task with $name, says why and changes nothing", async ({ step, fields, reason }) => {
    const comments = acknowledged();
    const agent = new ScriptedAgent([report]);
    const exit = await runStored({ ...DEFAULTS, step, comments, fields, agent });
    expect(Option.map(Exit.getCause(exit), Cause.pretty)).toEqual(Option.some(expect.stringContaining(reason)));
    expect(comments.writes).toEqual([]);
    expect(agent.asked).toEqual([]);
  });
});
