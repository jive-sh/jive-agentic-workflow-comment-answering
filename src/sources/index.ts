import { type BoundResource, Resources, WorkflowComments } from "@jive-sh/workflow-platform";
import { Effect, Record } from "effect";
import type { CommentSourceFailed, ICommentSource } from "./comment-source";
import { DOCUMENT_SOURCE, documentSource } from "./document";
import { PULL_REQUEST_SOURCE, pullRequestSource } from "./pull-request";
import { WORKFLOW_DIAGRAM, workflowDiagramSource } from "./workflow-diagram";

/** What any source's calls fail with. */
export type SourceFailure = WorkflowComments.WorkflowCommentsCallFailed | CommentSourceFailed;

/** The services a step that reads or writes comments lists, whichever source a task's comment came from. */
export const SOURCE_SERVICES = [WorkflowComments.WorkflowComments, Resources.Resources] as const;

/** The declared resources a step that reads or writes comments uses: each source that is a provider's resource. */
export const SOURCE_RESOURCES = [PULL_REQUEST_SOURCE, DOCUMENT_SOURCE] as const;

/**
 * What each source's calls change, for a step's activity to declare. Each list is every source's operation for that
 * call, so a step names what it does once, whichever source its task is on.
 */
export const SOURCE_EFFECTS = {
  read: [
    { op: "action", resource: WORKFLOW_DIAGRAM, name: "get" },
    { op: "action", resource: PULL_REQUEST_SOURCE, name: "pullRequestConversation" },
    { op: "action", resource: DOCUMENT_SOURCE, name: "readComment" },
  ],
  markSeen: [
    { op: "action", resource: WORKFLOW_DIAGRAM, name: "react" },
    { op: "action", resource: PULL_REQUEST_SOURCE, name: "reactToPullRequestComment" },
    { op: "action", resource: DOCUMENT_SOURCE, name: "replyToComment" },
    { op: "action", resource: DOCUMENT_SOURCE, name: "removeReply" },
  ],
  reply: [
    { op: "action", resource: WORKFLOW_DIAGRAM, name: "reply" },
    { op: "action", resource: PULL_REQUEST_SOURCE, name: "replyToPullRequest" },
    { op: "action", resource: DOCUMENT_SOURCE, name: "replyToComment" },
  ],
  edit: [
    { op: "action", resource: WORKFLOW_DIAGRAM, name: "edit" },
    { op: "action", resource: PULL_REQUEST_SOURCE, name: "editPullRequestComment" },
    { op: "action", resource: DOCUMENT_SOURCE, name: "editReply" },
  ],
  permission: [{ op: "action", resource: PULL_REQUEST_SOURCE, name: "accountPermission" }],
} as const;

/**
 * The comment source a task's comment came from, by the name its `source` field holds: the one place that knows which
 * sources there are. A provider's source reaches only the instance the run's resource is bound to, and a task of a
 * provider's source the run was given no binding of fails here, before anything is read or written. Every step reads and
 * writes comments through what this answers, never through a source itself.
 */
export const commentSourceOf = function* (task: {
  readonly fields: { readonly source: string };
  readonly resources: Readonly<Record<string, BoundResource>>;
}): Effect.fn.Return<ICommentSource<SourceFailure>, string, WorkflowComments.WorkflowComments | Resources.Resources> {
  const { source } = task.fields;
  if (source === WORKFLOW_DIAGRAM) return workflowDiagramSource(yield* WorkflowComments.WorkflowComments);
  const bound = () =>
    Effect.fromOption(
      Record.get(task.resources, source),
      () => `the run was given no ${source} to read comments from: the workflow is installed without that source, or nothing is bound to it`,
    );
  if (source === PULL_REQUEST_SOURCE) return pullRequestSource({ calls: yield* Resources.Resources, bound: yield* bound() });
  if (source === DOCUMENT_SOURCE) return documentSource({ calls: yield* Resources.Resources, bound: yield* bound() });
  return yield* Effect.fail(`no comment source is named ${source}`);
};
