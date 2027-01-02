import { TaskSchema } from "@jive-sh/workflow-platform";
import { Effect, Option, Schema } from "effect";

/**
 * A field every pass starts from empty, which a later step writes. A step reads and writes it as an Option. It is stored as
 * null while it is empty, and a task no step has written to yet has no key for it.
 */
const emptyUntilSet = <S extends Schema.Constraint>(schema: S) =>
  Schema.OptionFromNullOr(schema).pipe(Schema.withDecodingDefaultTypeKey(Effect.succeed(Option.none())));

/**
 * One comment to answer. The task carries only references: where the comment is (`source`), which comment, and what
 * happened to it (a new comment, or a reaction to one). Its words, its conversation and what it is on are read from the
 * source by each step, so the source stays their one owner. The agent's draft is the file `reply.json`, and its report of
 * approved work `work.json`.
 */
export const commentTask = TaskSchema.makeWithFiles({
  fields: Schema.Struct({
    /**
     * Where the comment was left: the name of the resource its start event names, `workflow-diagram` for an element of a
     * workflow's diagram in the Jive app, or a resource the workflow declares, such as `repository` for a repository's pull
     * requests. `src/sources/index.ts` says which sources there are.
     */
    source: Schema.String,
    /** The comment's id in its source. */
    comment: Schema.String,
    /** What made the task: a new comment, or a person's reaction to one. */
    event: Schema.Literals(["comment", "reaction"]),
    /** What the checked draft is: an answer, or a plan that waits for approval. */
    replyKind: emptyUntilSet(Schema.Literals(["answer", "plan"])),
    /** The reply Post reply posted, by its id in the source. */
    posted: emptyUntilSet(Schema.String),
    /** The agent's plan this comment or reaction approves, as Decide found it. */
    plan: emptyUntilSet(Schema.String),
    /** The acknowledgement Acknowledge posted for that plan, which Report outcome edits. */
    acknowledgement: emptyUntilSet(Schema.String),
    /**
     * How the work ended: Check work passed the agent's report of it, or gave up on it, or Work found the plan edited
     * since it was posted, before its first pass or between two.
     */
    workResult: emptyUntilSet(Schema.Literals(["done", "failed", "planEdited", "planEditedWhileWorking"])),
    /** Why Check work last sent the report back, which Report outcome says when the work stopped. */
    workProblems: emptyUntilSet(Schema.String),
  }),
  files: ["reply.json", "work.json"],
});

export type CommentFields = typeof commentTask.fields.Type;
