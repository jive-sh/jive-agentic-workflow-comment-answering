import { FileStore, Workflow } from "@jive-sh/workflow-platform";
import { Effect, Option, pipe } from "effect";
import { replyKey, replyText } from "../rules";
import { commentSourceOf, SOURCE_EFFECTS, SOURCE_RESOURCES, SOURCE_SERVICES } from "../sources";
import { DRAFT_FILE, draftOf, RETRIES, readTaskFile, step } from "./shared";

/**
 * POST REPLY: posts the checked draft in the comment's conversation once, under the comment's reply key, so a run tried
 * again posts nothing more; then takes the agent's seen mark off the comment. The only writer of the agent's reply.
 */
export const postReply = step.code({
  ...Workflow.STEP_DEFAULTS,
  maybeActivity: Option.some({
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Post the reply",
    description: "Post the answer or plan once and remove the seen reaction.",
    maybeQuestion: Option.some("What was posted?"),
    effects: [...SOURCE_EFFECTS.read, ...SOURCE_EFFECTS.reply, ...SOURCE_EFFECTS.markSeen],
  }),
  endStates: ["answered", "planned", "failed"],
  access: { ...Workflow.NO_ACCESS, services: [...SOURCE_SERVICES, FileStore.FileStore], resources: [...SOURCE_RESOURCES] },
  maybeRetries: Option.some(RETRIES),
  run: function* (task) {
    const source = yield* commentSourceOf(task);
    const draft = yield* draftOf(yield* readTaskFile({ files: task.files, name: DRAFT_FILE }));
    const read = yield* source.read({ comment: task.fields.comment });
    const posted = yield* source.reply({ conversation: read.conversation, text: replyText(draft), key: replyKey(task.fields.comment) });
    yield* source.markSeen({ comment: task.fields.comment, on: false });
    yield* Effect.logInfo(`posted ${posted.comment}${posted.created ? "" : ", which was already there"}`);
    return pipe(
      Workflow.outcome(draft.kind === "plan" ? "planned" : "answered"),
      Workflow.withFields({ posted: Option.some(posted.comment) }),
      Workflow.withNote(posted.created ? `posted ${posted.comment}` : `the reply ${posted.comment} was already posted`),
    );
  },
});
