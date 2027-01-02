import { COMMENT_TASK_EVENT, type ResourceEventMapper } from "@jive-sh/workflow-platform";
import { Option, pipe, Schema } from "effect";
import { commentRef, PULL_REQUEST_SOURCE } from "./pull-request";

/**
 * The start event a git host's pull request comments and reactions arrive at: the one every comment's task starts at, which the
 * organization's server starts a diagram comment's task at too.
 */
export const PULL_REQUEST_EVENT = COMMENT_TASK_EVENT;

/** The payload fields the task is made from, of both events; every other field the provider sends is left out. */
const CommentPayload = Schema.Struct({ prNumber: Schema.Int.check(Schema.isGreaterThan(0)), commentId: Schema.String });
const ReactionPayload = Schema.Struct({ ...CommentPayload.fields, reaction: Schema.String });

/**
 * The task a git host's event about a pull request comment starts: its source is the workflow's repository, and its
 * comment that comment, on the repository the event says it is on. Decide reads it there and ignores one on any repository
 * but the bound one. A new comment makes a `comment` task; a 👍 (`+1`) a `reaction` task, and every other reaction none,
 * since only a 👍 can ask something of the workflow. Pure: the organization attaches it with
 * `withEventMapper(commentAnswering, PULL_REQUEST_EVENT, pullRequestCommentFields)`.
 */
export const pullRequestCommentFields: ResourceEventMapper = (event) => {
  const at = (payload: typeof CommentPayload.Type) => ({ repository: event.instance, number: payload.prNumber, comment: payload.commentId });
  if (event.eventType === "pull_request.comment.created")
    return Option.map(Schema.decodeUnknownOption(CommentPayload)(event.payload), (payload) => ({
      source: PULL_REQUEST_SOURCE,
      comment: commentRef(at(payload)),
      event: "comment",
    }));
  if (event.eventType === "pull_request.comment.reacted")
    return pipe(
      Schema.decodeUnknownOption(ReactionPayload)(event.payload),
      Option.filter((payload) => payload.reaction === "+1"),
      Option.map((payload) => ({ source: PULL_REQUEST_SOURCE, comment: commentRef(at(payload)), event: "reaction" })),
    );
  return Option.none();
};
