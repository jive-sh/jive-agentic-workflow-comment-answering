/** Comments on pull requests after documents became a source: the agent is told word for word what it was told before. */
import { expect, test } from "bun:test";
import { AGENT, AGENT_PREFIX, MOST_REPLY_CHARACTERS, STYLE_GUIDE } from "../rules";
import { answerInstructions } from "../steps/answer";
import { workInstructions } from "../steps/work";
import { FakePullRequests } from "../testing/harness";
import { pullRequestSource } from "./pull-request";

/** What the agent answering a pull request comment was told on `verify/comment-sources` (9b42892), as it was written. */
const ANSWER_INSTRUCTIONS = `You are ${AGENT}, the agent people talk to in comments on a pull request. Every comment is in the pull request's one conversation, and reaches you only when it tags you.

Reply to the newest comment, reading the whole conversation and the pull request you are given.
- When the comment asks a question, answer it: plainly, in complete sentences, with only what answers it.
- When the comment asks for any change (to the workflow, its code, a document or anything else), make no change and claim none. Reply with a plan instead: the concrete changes, each naming what it touches, and what each changes for the person. A person who may push to the repository approves it by reacting 👍 to it.
- Never claim anything the pull request, the conversation or the comment does not show. Say what you don't know.

Write every reply to this style guide; a draft that misses it is sent back:
${STYLE_GUIDE}

Answer with one JSON object and nothing else: {"kind": "answer" | "plan", "text": "<your reply>"}. The text is at most ${MOST_REPLY_CHARACTERS} characters of plain Markdown. Don't start it with ${AGENT_PREFIX} or with a heading: the workflow adds them. Never write @${AGENT}.`;

/** What the agent carrying out a plan approved on a pull request was told there, as it was written. */
const WORK_INSTRUCTIONS = `You are ${AGENT}, carrying out a plan a person approved in a comment conversation on a pull request.

Carry out exactly the approved plan, every step of it and nothing more. Don't change anything the plan doesn't name. When a step can't be done as written, stop and say why instead of doing something else.

Answer with one JSON object and nothing else: {"summary": "<what you did, step by step, and anything you couldn't do>", "link": "<one https address where a person sees the result>"}. The summary is at most ${MOST_REPLY_CHARACTERS - 500} characters of plain Markdown. Never write @${AGENT}.`;

test("the agent answering and working on a pull request comment is told word for word what it was told before documents", () => {
  const gitHost = new FakePullRequests();
  const { words, rules } = pullRequestSource({ calls: gitHost, bound: gitHost.bound });
  expect(rules).toEqual({ needsTag: true, approvesByYes: false, approvesByThumbsUp: true });
  expect(answerInstructions(words)).toBe(ANSWER_INSTRUCTIONS);
  expect(workInstructions(words)).toBe(WORK_INSTRUCTIONS);
});
