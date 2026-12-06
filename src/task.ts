import { TaskSchema } from "@jive-sh/workflow-platform"
import { Effect, Schema } from "effect"

/** A field every pass starts from empty: null, which a later step writes (an absent key can't be unset). */
const emptyUntilSet = <S extends Schema.Top>(schema: S) => Schema.NullOr(schema).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)))

/**
 * One comment to answer. The task carries only references: where the comment is (`source`), which comment, and what
 * happened to it (a new comment, or a reaction to one). Its words, its conversation and what it is on are read from the
 * source by each step, so the source stays their one owner. The agent's draft is the file `reply.json`.
 */
export const commentTask = TaskSchema.make({
  fields: Schema.Struct({
    /** Where the comment was left: today only on an element of a workflow's diagram in the Jive app. */
    source: Schema.Literal("workflow-diagram"),
    /** The comment's id in its source. */
    comment: Schema.String,
    /** What made the task: a new comment, or a person's reaction to one. */
    event: Schema.Literals(["comment", "reaction"]),
    /** How many drafts Check reply has read for this comment; it gives up after `MOST_DRAFTS`. */
    drafts: Schema.Finite.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
    /** What the checked draft is: an answer, or a plan that waits for approval. */
    replyKind: emptyUntilSet(Schema.Literals(["answer", "plan"])),
    /** The reply Post reply posted, by its id in the source. */
    posted: emptyUntilSet(Schema.String),
  }),
  files: ["reply.json"],
})

export type CommentFields = typeof commentTask.fields.Type
