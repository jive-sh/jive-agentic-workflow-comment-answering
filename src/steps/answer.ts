import { AgentRunner, WorkflowComments } from "@jive-sh/workflow-platform";
import { Option } from "effect";
import { AGENT, AGENT_PREFIX, MOST_REPLY_CHARACTERS, STYLE_GUIDE } from "../rules";
import { DRAFT_FILE, RETRIES, step } from "./shared";

/** What the agent is told to be, the same for every comment, so the provider reads it from its cache. */
export const ANSWER_INSTRUCTIONS = `You are ${AGENT}, the agent people talk to in comments on a Jive workflow's diagram. Each comment is on one element of the workflow's graph: a step, a decision, an event, a line or an end state, named by a key such as step:<id>.

Reply to the newest comment, reading the whole conversation and the graph you are given.
- When the comment asks a question, answer it: plainly, in complete sentences, with only what answers it. Name every step, field and end state in plain words as its id in the graph reads (checkReply is "Check reply"), never by the bare id.
- When the comment asks for any change (to the workflow, its code, a document or anything else), make no change and claim none. Reply with a plan instead: the concrete changes, each naming what it touches, and what each changes for the person. A person approves it by replying "yes".
- Never claim anything the graph, the conversation or the comment does not show. Say what you don't know.

Write every reply to this style guide; a draft that misses it is sent back:
${STYLE_GUIDE}

Answer with one JSON object and nothing else: {"kind": "answer" | "plan", "text": "<your reply>"}. The text is at most ${MOST_REPLY_CHARACTERS} characters of plain Markdown. Don't start it with ${AGENT_PREFIX} or with a heading: the workflow adds them. Never write @${AGENT}.`;

/** The steps that send a draft back to Answer with why, in their notes. */
const SENDS_BACK: ReadonlyArray<string> = ["checkReply", "checkStyle"];

/**
 * ANSWER: the agent reads the comment, its conversation and the graph of the version it is on, and drafts an answer or a
 * plan into `reply.json`. A draft Check reply or Check style sent back comes with why, from the task's notes.
 */
export const answer = step.agent({
  modelGroup: "drafting",
  activity: {
    title: "Draft a reply",
    description: "Write an answer or a plan using the conversation and the workflow diagram.",
    question: "Is the draft ready?",
    effects: [{ op: "action", resource: "workflow-diagram", name: "get" }],
  },
  endStates: ["drafted", "failed"],
  access: { services: [AgentRunner.AgentRunner, WorkflowComments.WorkflowComments] },
  retries: RETRIES,
  run: function* (task) {
    const comments = yield* WorkflowComments.WorkflowComments;
    const read = yield* comments.get({ comment: task.fields.comment });
    const sentBack = task.notes
      .filter((note) => Option.exists(Option.fromUndefinedOr(note.step), (step) => SENDS_BACK.includes(step)))
      .map((note) => note.note);
    const conversation = read.comments
      .map(
        (comment) =>
          `[${comment.id}] ${comment.author.kind === "agent" ? `agent ${comment.author.agent}` : `person ${comment.author.account}`}: ${comment.text}`,
      )
      .join("\n\n");
    const prompt = [
      `The comment is on ${read.place.element} of the workflow ${read.place.workflow}, ${read.place.version.kind === "current" ? "its installed version" : `its proposal ${read.place.version.ref}`}. Its link: ${read.place.link}`,
      `The conversation, oldest first:\n\n${conversation}`,
      `Reply to the newest comment, [${read.comment.id}].`,
      ...(sentBack.length > 0 ? [`Your earlier drafts were sent back:\n${sentBack.map((why) => `- ${why}`).join("\n")}`] : []),
    ].join("\n\n");
    const runner = yield* AgentRunner.AgentRunner;
    const result = yield* runner.run({
      instructions: ANSWER_INSTRUCTIONS,
      cached: `The graph of that version of ${read.place.workflow}:\n${JSON.stringify(read.place.graph)}`,
      prompt,
      files: [],
      tools: { kind: "none" },
    });
    return {
      endState: "drafted" as const,
      files: [{ name: DRAFT_FILE, bytes: new TextEncoder().encode(result.output) }],
      note: result.stoppedAtTurnLimit ? "the agent stopped at its turn limit before it answered" : `drafted by ${result.agent}`,
    };
  },
});
