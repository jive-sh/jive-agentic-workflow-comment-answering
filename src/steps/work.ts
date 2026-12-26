import { AgentRunner, WorkflowComments, Workflow } from "@jive-sh/workflow-platform";
import { Effect, Option, pipe } from "effect";
import { AGENT, MOST_REPLY_CHARACTERS } from "../rules";
import { RETRIES, step, WORK_FILE } from "./shared";

/** What the agent is told to be when it carries out an approved plan. */
export const WORK_INSTRUCTIONS = `You are ${AGENT}, carrying out a plan a person approved in a comment conversation on a Jive workflow's diagram.

Carry out exactly the approved plan, every step of it and nothing more. Don't change anything the plan doesn't name. When a step can't be done as written, stop and say why instead of doing something else.

Answer with one JSON object and nothing else: {"summary": "<what you did, step by step, and anything you couldn't do>", "link": "<one https address where a person sees the result>"}. The summary is at most ${MOST_REPLY_CHARACTERS - 500} characters of plain Markdown. Never write @${AGENT}.`;

/**
 * The agent's working folder: the folder of the worker that takes the step. Which worker that is, and what it holds there
 * (a checkout of the repository the plan changes), waits on where the agent runs.
 */
export const WORK_FOLDER = ".";

/**
 * WORK: the agent carries out the approved plan in its working folder and reports what it did and where a person sees it,
 * into `work.json`. A report Check work sent back comes with why, from the task's notes.
 */
export const work = step.agent({
  ...Workflow.STEP_DEFAULTS,
  modelGroup: "drafting",
  maybeActivity: Option.some({
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Carry out the plan",
    description: "Complete the approved work and record the result with a link.",
    maybeQuestion: Option.some("Is the report ready?"),
    effects: [{ op: "action", resource: "workflow-diagram", name: "get" }],
  }),
  endStates: ["worked", "failed"],
  access: { ...Workflow.NO_ACCESS, services: [AgentRunner.AgentRunner, WorkflowComments.WorkflowComments] },
  maybeRetries: Option.some(RETRIES),
  run: function* (task) {
    const plan = yield* Effect.fromOption(task.fields.plan, () => "an approval reached Work with no plan");
    const comments = yield* WorkflowComments.WorkflowComments;
    const read = yield* comments.get({ comment: plan });
    const sentBack = task.notes.filter((note) => Option.contains(Option.fromUndefinedOr(note.step), "checkWork")).map((note) => note.note);
    const conversation = read.comments
      .map(
        (comment) =>
          `[${comment.id}] ${comment.author.kind === "agent" ? `agent ${comment.author.agent}` : `person ${comment.author.account}`}: ${comment.text}`,
      )
      .join("\n\n");
    const prompt = [
      `The conversation is on ${read.place.element} of the workflow ${read.place.workflow}, ${read.place.version.kind === "current" ? "its installed version" : `its proposal ${read.place.version.ref}`}. Its link: ${read.place.link}`,
      `The conversation, oldest first:\n\n${conversation}`,
      `The approved plan is [${plan}]. Carry it out.`,
      ...(sentBack.length > 0 ? [`Your earlier reports were sent back:\n${sentBack.map((why) => `- ${why}`).join("\n")}`] : []),
    ].join("\n\n");
    const runner = yield* AgentRunner.AgentRunner;
    const result = yield* runner.run({
      ...AgentRunner.RUN_DEFAULTS,
      maybeInstructions: Option.some(WORK_INSTRUCTIONS),
      maybeCached: Option.some(`The graph of that version of ${read.place.workflow}:\n${JSON.stringify(read.place.graph)}`),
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
