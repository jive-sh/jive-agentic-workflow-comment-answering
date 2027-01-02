/** Comments on diagrams after the sources were made generic: the agent is told and asked what 0.9.4 told and asked it, but a proposal's graph is read as a stranger's words. */
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { AGENT, AGENT_PREFIX, MOST_REPLY_CHARACTERS, STYLE_GUIDE } from "../rules";
import { answerInstructions } from "../steps/answer";
import { workInstructions } from "../steps/work";
import { FakeComments } from "../testing/harness";
import { workflowDiagramSource } from "./workflow-diagram";

/** 0.9.4's `ANSWER_INSTRUCTIONS`, as it was written. */
const ANSWER_INSTRUCTIONS_094 = `You are ${AGENT}, the agent people talk to in comments on a Jive workflow's diagram. Each comment is on one element of the workflow's graph: a step, a decision, an event, a line or an end state, named by a key such as step:<id>.

Reply to the newest comment, reading the whole conversation and the graph you are given.
- When the comment asks a question, answer it: plainly, in complete sentences, with only what answers it. Name every step, field and end state in plain words as its id in the graph reads (checkReply is "Check reply"), never by the bare id.
- When the comment asks for any change (to the workflow, its code, a document or anything else), make no change and claim none. Reply with a plan instead: the concrete changes, each naming what it touches, and what each changes for the person. A person approves it by replying "yes".
- Never claim anything the graph, the conversation or the comment does not show. Say what you don't know.

Write every reply to this style guide; a draft that misses it is sent back:
${STYLE_GUIDE}

Answer with one JSON object and nothing else: {"kind": "answer" | "plan", "text": "<your reply>"}. The text is at most ${MOST_REPLY_CHARACTERS} characters of plain Markdown. Don't start it with ${AGENT_PREFIX} or with a heading: the workflow adds them. Never write @${AGENT}.`;

/** 0.9.4's `WORK_INSTRUCTIONS`, as it was written. */
const WORK_INSTRUCTIONS_094 = `You are ${AGENT}, carrying out a plan a person approved in a comment conversation on a Jive workflow's diagram.

Carry out exactly the approved plan, every step of it and nothing more. Don't change anything the plan doesn't name. When a step can't be done as written, stop and say why instead of doing something else.

Answer with one JSON object and nothing else: {"summary": "<what you did, step by step, and anything you couldn't do>", "link": "<one https address where a person sees the result>"}. The summary is at most ${MOST_REPLY_CHARACTERS - 500} characters of plain Markdown. Never write @${AGENT}.`;

test("the agent answering and working on a diagram comment is told word for word what 0.9.4 told it", () => {
  const { words } = workflowDiagramSource(new FakeComments());
  expect(answerInstructions(words)).toBe(ANSWER_INSTRUCTIONS_094);
  expect(workInstructions(words)).toBe(WORK_INSTRUCTIONS_094);
});

test.each([
  {
    name: "its installed version, as 0.9.4 did",
    version: { kind: "current" } as const,
    description: "step:judge of the workflow skillRefinement, its installed version",
    context: { text: 'The graph of that version of skillRefinement:\n{"name":"skillRefinement"}', name: "the graph", byOwners: true },
  },
  {
    name: "a proposal, which anyone may have opened, with its graph and element as a stranger's words",
    version: { kind: "proposal", ref: "pull/3" } as const,
    description: "an element of the workflow skillRefinement, its proposal pull/3",
    context: {
      text: 'The element the comment is on: step:judge\n\nThe graph of that version of skillRefinement:\n{"name":"skillRefinement"}',
      name: "the proposal's graph",
      byOwners: false,
    },
  },
])("a comment on $name is placed and given its graph", async ({ version, description, context }) => {
  const graph = { name: "skillRefinement" };
  const comments = new FakeComments({ workflow: "skillRefinement", version, element: "step:judge", link: "https://jive.sh/comments", graph });
  const id = comments.add({ author: { kind: "person", account: "member" }, text: "Why?" });
  const read = await Effect.runPromise(Effect.gen(() => workflowDiagramSource(comments).read({ comment: id })));
  expect(read.place).toEqual({ description, link: "https://jive.sh/comments", context });
  expect(read.comment).toMatchObject({ id, text: "Why?" });
});

test("on a diagram every person's comment counts, a yes or a 👍 approves, and any member may approve", async () => {
  const source = workflowDiagramSource(new FakeComments());
  expect(source.rules).toEqual({ needsTag: false, approvesByYes: true, approvesByThumbsUp: true });
  expect(await Effect.runPromise(Effect.gen(() => source.mayApprove({ account: "member" })))).toBe(true);
});
