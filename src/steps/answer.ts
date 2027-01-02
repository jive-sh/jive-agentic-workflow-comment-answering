import { AgentRunner, Workflow } from "@jive-sh/workflow-platform";
import { Option, pipe } from "effect";
import { AGENT, AGENT_PREFIX, MOST_REPLY_CHARACTERS, STYLE_GUIDE } from "../rules";
import { commentSourceOf, SOURCE_EFFECTS, SOURCE_RESOURCES, SOURCE_SERVICES } from "../sources";
import type { SourceWords } from "../sources/comment-source";
import { answerReading } from "./reading";
import { DRAFT_FILE, RETRIES, step } from "./shared";

/** What the agent is told to be, the same for every comment of a source, so the provider reads it from its cache. */
export const answerInstructions = (words: SourceWords) => `You are ${AGENT}, the agent people talk to in comments on ${words.on}. ${words.orientation}

Reply to the newest comment, reading the whole conversation and ${words.given} you are given.
- When the comment asks a question, answer it: plainly, in complete sentences, with only what answers it.${words.naming === "" ? "" : ` ${words.naming}`}
- When the comment asks for any change (to the workflow, its code, a document or anything else), make no change and claim none. Reply with a plan instead: the concrete changes, each naming what it touches, and what each changes for the person. ${words.approval}
- Never claim anything ${words.given}, the conversation or the comment does not show. Say what you don't know.

Write every reply to this style guide; a draft that misses it is sent back:
${STYLE_GUIDE}

Answer with one JSON object and nothing else: {"kind": "answer" | "plan", "text": "<your reply>"}. The text is at most ${MOST_REPLY_CHARACTERS} characters of plain Markdown. Don't start it with ${AGENT_PREFIX} or with a heading: the workflow adds them. Never write @${AGENT}.`;

/** The steps that send a draft back to Answer with why, in their notes. */
const SENDS_BACK: ReadonlyArray<string> = ["checkReply", "checkStyle"];

/**
 * ANSWER: the agent reads the comment, its conversation and what it is on (the graph of a workflow's version, or a pull
 * request), with what someone who may not ask it wrote marked as theirs (`answerReading`), and drafts an answer or a plan
 * into `reply.json`. A draft Check reply or Check style sent back comes with why, from the task's notes.
 */
export const answer = step.agent({
  ...Workflow.STEP_DEFAULTS,
  modelGroup: "drafting",
  maybeActivity: Option.some({
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Draft a reply",
    description: "Write an answer or a plan using the conversation and the workflow diagram.",
    maybeQuestion: Option.some("Is the draft ready?"),
    effects: [...SOURCE_EFFECTS.read, ...SOURCE_EFFECTS.permission],
  }),
  endStates: ["drafted", "failed"],
  access: { ...Workflow.NO_ACCESS, services: [AgentRunner.AgentRunner, ...SOURCE_SERVICES], resources: [...SOURCE_RESOURCES] },
  maybeRetries: Option.some(RETRIES),
  run: function* (task) {
    const source = yield* commentSourceOf(task);
    const read = yield* source.read({ comment: task.fields.comment });
    const reading = yield* answerReading({ source, read });
    const sentBack = task.notes
      .filter((note) => Option.exists(Option.fromUndefinedOr(note.step), (step) => SENDS_BACK.includes(step)))
      .map((note) => note.note);
    const prompt = [
      `The comment is on ${read.place.description}. Its link: ${read.place.link}`,
      ...reading.notes,
      `The conversation, oldest first:\n\n${reading.conversation}`,
      `Reply to the newest comment, [${read.comment.id}].`,
      ...(sentBack.length > 0 ? [`Your earlier drafts were sent back:\n${sentBack.map((why) => `- ${why}`).join("\n")}`] : []),
    ].join("\n\n");
    const runner = yield* AgentRunner.AgentRunner;
    const result = yield* runner.run({
      ...AgentRunner.RUN_DEFAULTS,
      maybeInstructions: Option.some(answerInstructions(source.words)),
      maybeCached: reading.maybeContext,
      prompt,
      files: [],
      tools: { kind: "none" },
    });
    return pipe(
      Workflow.outcome("drafted"),
      Workflow.withFiles([{ name: DRAFT_FILE, bytes: new TextEncoder().encode(result.output) }]),
      Workflow.withNote(result.stoppedAtTurnLimit ? "the agent stopped at its turn limit before it answered" : `drafted by ${result.agent}`),
    );
  },
});
