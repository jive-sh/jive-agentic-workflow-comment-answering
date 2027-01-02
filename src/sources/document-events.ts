import type { ResourceEventMapper } from "@jive-sh/workflow-platform";
import { Option, Schema } from "effect";
import { conversationRef, DOCUMENT_SOURCE, replyRef } from "./document";

/** The start event a document's comments arrive at, which the diagram names by its element's id. */
export const DOCUMENT_EVENT = "documentComment";

/**
 * The payload fields the task is made from; `byConnection` is left out with the rest, since the connected account may be a
 * person's own, whose words are theirs.
 */
const CommentPayload = Schema.Struct({ comment: Schema.String, reply: Schema.OptionFromNullOr(Schema.String) });

/**
 * The task a document's event about a new comment, or a new reply to one, starts: its source is the workflow's document,
 * and its comment that comment or reply, on the document the event says it is on. Decide reads it there and ignores one
 * on any document but the bound one, and any post of the agent's own. Pure: the organization attaches it with
 * `withEventMapper(commentAnswering, DOCUMENT_EVENT, documentCommentFields)`.
 */
export const documentCommentFields: ResourceEventMapper = (event) => {
  if (event.eventType !== "document.comment") return Option.none();
  return Option.map(Schema.decodeUnknownOption(CommentPayload)(event.payload), (payload) => {
    const at = { document: event.instance, conversation: payload.comment };
    return {
      source: DOCUMENT_SOURCE,
      comment: Option.match(payload.reply, { onNone: () => conversationRef(at), onSome: (reply) => replyRef({ ...at, reply }) }),
      event: "comment",
    };
  });
};
