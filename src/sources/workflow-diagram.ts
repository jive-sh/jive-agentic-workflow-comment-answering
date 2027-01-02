import type { WorkflowComments } from "@jive-sh/workflow-platform";
import { Option } from "effect";
import { AGENT, SEEN } from "../rules";
import type { ICommentSource, SourceComment } from "./comment-source";

/** The name a task gives this source: the resource its start event names, the platform's own diagram comments. */
export const WORKFLOW_DIAGRAM = "workflow-diagram";

/**
 * Comments on an element of a workflow's diagram, which the organization's server keeps (`WorkflowComments`): every
 * member's comment is for the agent, and any member's "yes" or 👍 approves a plan. The server keeps one reply per
 * conversation and key, and refuses an edit of anything but the agent's own reply.
 */
export const workflowDiagramSource = (comments: WorkflowComments.IWorkflowComments): ICommentSource<WorkflowComments.WorkflowCommentsCallFailed> => ({
  rules: { needsTag: false, approvesByYes: true, approvesByThumbsUp: true },
  showsErrors: true,
  words: {
    on: "a Jive workflow's diagram",
    orientation:
      "Each comment is on one element of the workflow's graph: a step, a decision, an event, a line or an end state, named by a key such as step:<id>.",
    given: "the graph",
    naming: 'Name every step, field and end state in plain words as its id in the graph reads (checkReply is "Check reply"), never by the bare id.',
    approval: 'A person approves it by replying "yes".',
  },
  *read(input) {
    const read = yield* comments.get(input);
    const { place } = read;
    const asSource = (comment: WorkflowComments.WorkflowComment): SourceComment => ({ ...comment, edited: Option.isSome(comment.maybeEditedAt) });
    const graph = `The graph of that version of ${place.workflow}:\n${JSON.stringify(place.graph)}`;
    // The installed version is the members' own. A proposal may be a pull request anyone opened, so its graph, and the key
    // of the element the comment is on, which that graph names, are a stranger's words.
    const placed =
      place.version.kind === "current"
        ? {
            description: `${place.element} of the workflow ${place.workflow}, its installed version`,
            context: { text: graph, name: "the graph", byOwners: true },
          }
        : {
            description: `an element of the workflow ${place.workflow}, its proposal ${place.version.ref}`,
            context: { text: `The element the comment is on: ${place.element}\n\n${graph}`, name: "the proposal's graph", byOwners: false },
          };
    return {
      place: { ...placed, link: place.link },
      conversation: read.conversation,
      comment: asSource(read.comment),
      comments: read.comments.map(asSource),
    };
  },
  *markSeen(input) {
    yield* comments.react({ comment: input.comment, agent: AGENT, emoji: SEEN, on: input.on });
  },
  *reply(input) {
    return yield* comments.reply({ ...input, agent: AGENT });
  },
  *edit(input) {
    yield* comments.edit(input);
  },
  *mayAsk() {
    return true;
  },
  *mayApprove() {
    return true;
  },
});
