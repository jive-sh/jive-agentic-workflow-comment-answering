import { AgentRunner, Workflow } from "@jive-sh/workflow-platform";
import { Effect, Option, pipe } from "effect";
import { AGENT, MOST_REPLY_CHARACTERS } from "../rules";
import { commentSourceOf, SOURCE_EFFECTS, SOURCE_RESOURCES, SOURCE_SERVICES } from "../sources";
import type { SourceWords } from "../sources/comment-source";
import { workReading } from "./reading";
import { RETRIES, step, WORK_FILE } from "./shared";

/** What the agent is told to be when it carries out an approved plan of a source. */
export const workInstructions = (words: SourceWords) => `You are ${AGENT}, carrying out a plan a person approved in a comment conversation on ${words.on}.

Carry out exactly the approved plan, every step of it and nothing more. Don't change anything the plan doesn't name. When a step can't be done as written, stop and say why instead of doing something else.

Answer with one JSON object and nothing else: {"summary": "<what you did, step by step, and anything you couldn't do>", "link": "<one https address where a person sees the result>"}. The summary is at most ${MOST_REPLY_CHARACTERS - 500} characters of plain Markdown. Never write @${AGENT}.`;

/**
 * The agent's working folder: the folder of the worker that takes the step. Which worker that is, and what it holds there
 * (a checkout of the repository the plan changes), waits on where the agent runs.
 */
export const WORK_FOLDER = ".";

/**
 * WORK: the agent carries out the approved plan in its working folder and reports what it did and where a person sees it,
 * into `work.json`. It reads the conversation as `workReading` says: nothing by someone who may not ask it. A report
 * Check work sent back comes with why, from the task's notes. A plan someone edited since it was posted, before or after
 * its approval, ends `planEdited` before the agent is asked, and Report outcome says so: that none of it was carried out,
 * or, when an earlier pass already ran, that the work stopped and some of it may be done.
 */
export const work = step.agent({
  ...Workflow.STEP_DEFAULTS,
  modelGroup: "drafting",
  maybeActivity: Option.some({
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Carry out the plan",
    description: "Complete the approved work and record the result with a link.",
    maybeQuestion: Option.some("Is the report ready?"),
    effects: [...SOURCE_EFFECTS.read, ...SOURCE_EFFECTS.permission],
  }),
  endStates: ["worked", "planEdited", "failed"],
  access: { ...Workflow.NO_ACCESS, services: [AgentRunner.AgentRunner, ...SOURCE_SERVICES], resources: [...SOURCE_RESOURCES] },
  maybeRetries: Option.some(RETRIES),
  run: function* (task) {
    const plan = yield* Effect.fromOption(task.fields.plan, () => "an approval reached Work with no plan");
    const source = yield* commentSourceOf(task);
    const read = yield* source.read({ comment: plan });
    const sentBack = task.notes.filter((note) => Option.contains(Option.fromUndefinedOr(note.step), "checkWork")).map((note) => note.note);
    // A report Check work sent back means an earlier pass ran, which may have changed files already.
    if (read.comment.edited && sentBack.length > 0)
      return pipe(
        Workflow.outcome("planEdited"),
        Workflow.withFields({ workResult: Option.some("planEditedWhileWorking" as const) }),
        Workflow.withNote(`the plan ${plan} was edited while it was being carried out, so the work stopped; some of it may already be done`),
      );
    if (read.comment.edited)
      return pipe(
        Workflow.outcome("planEdited"),
        Workflow.withFields({ workResult: Option.some("planEdited" as const) }),
        Workflow.withNote(`the plan ${plan} was edited after it was posted, so none of it was carried out`),
      );
    const reading = yield* workReading({ source, read });
    const prompt = [
      `The conversation is on ${read.place.description}. Its link: ${read.place.link}`,
      ...reading.notes,
      `The conversation, oldest first:\n\n${reading.conversation}`,
      `The approved plan is [${plan}]. Carry it out.`,
      ...(sentBack.length > 0 ? [`Your earlier reports were sent back:\n${sentBack.map((why) => `- ${why}`).join("\n")}`] : []),
    ].join("\n\n");
    const runner = yield* AgentRunner.AgentRunner;
    const result = yield* runner.run({
      ...AgentRunner.RUN_DEFAULTS,
      maybeInstructions: Option.some(workInstructions(source.words)),
      maybeCached: reading.maybeContext,
      prompt,
      files: [],
      tools: { kind: "working", folder: WORK_FOLDER, maxTurns: 50, mayWrite: ["**"] },
    });
    return pipe(
      Workflow.outcome("worked"),
      Workflow.withFiles([{ name: WORK_FILE, bytes: new TextEncoder().encode(result.output) }]),
      Workflow.withNote(result.stoppedAtTurnLimit ? "the agent stopped at its turn limit before it reported" : `worked by ${result.agent}`),
    );
  },
});
