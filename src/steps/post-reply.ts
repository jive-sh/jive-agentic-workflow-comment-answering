import { FileStore, WorkflowComments } from "@jive-sh/workflow-platform";
import { Effect, Option } from "effect";
import { AGENT, replyKey, replyText, SEEN } from "../rules";
import { DRAFT_FILE, draftOf, RETRIES, readTaskFile, step } from "./shared";

/**
 * POST REPLY: posts the checked draft in the comment's conversation once, under the comment's reply key, so a run tried
 * again posts nothing more; then takes the agent's 👀 off the comment. The only writer of the agent's reply.
 */
export const postReply = step.code({
  activity: {
    title: "Post the reply",
    description: "Post the answer or plan once and remove the seen reaction.",
    question: "What was posted?",
    effects: [
      { op: "action", resource: "workflow-diagram", name: "get" },
      { op: "action", resource: "workflow-diagram", name: "reply" },
      { op: "action", resource: "workflow-diagram", name: "react" },
    ],
  },
  endStates: ["answered", "planned", "failed"],
  access: { services: [WorkflowComments.WorkflowComments, FileStore.FileStore] },
  retries: RETRIES,
  run: function* (task) {
    const comments = yield* WorkflowComments.WorkflowComments;
    const draft = yield* draftOf(yield* readTaskFile({ files: task.files, name: DRAFT_FILE }));
    const read = yield* comments.get({ comment: task.fields.comment });
    const posted = yield* comments.reply({ conversation: read.conversation, agent: AGENT, text: replyText(draft), key: replyKey(task.fields.comment) });
    yield* comments.react({ comment: task.fields.comment, agent: AGENT, emoji: SEEN, on: false });
    yield* Effect.logInfo(`posted ${posted.comment}${posted.created ? "" : ", which was already there"}`);
    return {
      endState: draft.kind === "plan" ? ("planned" as const) : ("answered" as const),
      fields: { posted: Option.some(posted.comment) },
      note: posted.created ? `posted ${posted.comment}` : `the reply ${posted.comment} was already posted`,
    };
  },
});
