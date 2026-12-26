import { FileStore, WorkflowComments, Workflow } from "@jive-sh/workflow-platform";
import { Effect, Option, pipe } from "effect";
import { AGENT, replyKey, replyText, SEEN } from "../rules";
import { DRAFT_FILE, draftOf, RETRIES, readTaskFile, step } from "./shared";

/**
 * POST REPLY: posts the checked draft in the comment's conversation once, under the comment's reply key, so a run tried
 * again posts nothing more; then takes the agent's 👀 off the comment. The only writer of the agent's reply.
 */
export const postReply = step.code({
  ...Workflow.STEP_DEFAULTS,
  maybeActivity: Option.some({
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Post the reply",
    description: "Post the answer or plan once and remove the seen reaction.",
    maybeQuestion: Option.some("What was posted?"),
    effects: [
      { op: "action", resource: "workflow-diagram", name: "get" },
      { op: "action", resource: "workflow-diagram", name: "reply" },
      { op: "action", resource: "workflow-diagram", name: "react" },
    ],
  }),
  endStates: ["answered", "planned", "failed"],
  access: { ...Workflow.NO_ACCESS, services: [WorkflowComments.WorkflowComments, FileStore.FileStore] },
  maybeRetries: Option.some(RETRIES),
  run: function* (task) {
    const comments = yield* WorkflowComments.WorkflowComments;
    const draft = yield* draftOf(yield* readTaskFile({ files: task.files, name: DRAFT_FILE }));
    const read = yield* comments.get({ comment: task.fields.comment });
    const posted = yield* comments.reply({ conversation: read.conversation, agent: AGENT, text: replyText(draft), key: replyKey(task.fields.comment) });
    yield* comments.react({ comment: task.fields.comment, agent: AGENT, emoji: SEEN, on: false });
    yield* Effect.logInfo(`posted ${posted.comment}${posted.created ? "" : ", which was already there"}`);
    return pipe(
      Workflow.outcome(draft.kind === "plan" ? "planned" : "answered"),
      Workflow.withFields({ posted: Option.some(posted.comment) }),
      Workflow.withNote(posted.created ? `posted ${posted.comment}` : `the reply ${posted.comment} was already posted`),
    );
  },
});
