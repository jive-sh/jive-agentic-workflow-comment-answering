import { type BoundResource, Resources, WorkflowComments } from "@jive-sh/workflow-platform";
import { Effect, Record } from "effect";
import type { CommentSourceFailed, ICommentSource } from "./comment-source";
import { PULL_REQUEST_SOURCE, pullRequestSource } from "./pull-request";
import { WORKFLOW_DIAGRAM, workflowDiagramSource } from "./workflow-diagram";

/** What any source's calls fail with. */
export type SourceFailure = WorkflowComments.WorkflowCommentsCallFailed | CommentSourceFailed;

/** The services a step that reads or writes comments lists, whichever source a task's comment came from. */
export const SOURCE_SERVICES = [WorkflowComments.WorkflowComments, Resources.Resources] as const;

/** The declared resources a step that reads or writes comments uses: each source that is a provider's resource. */
export const SOURCE_RESOURCES = [PULL_REQUEST_SOURCE] as const;

/**
 * What each source's calls change, for a step's activity to declare. Each list is every source's operation for that
 * call, so a step names what it does once, whichever source its task is on.
 */
export const SOURCE_EFFECTS = {
  read: [
    { op: "action", resource: WORKFLOW_DIAGRAM, name: "get" },
    { op: "action", resource: PULL_REQUEST_SOURCE, name: "pullRequestConversation" },
  ],
  markSeen: [
    { op: "action", resource: WORKFLOW_DIAGRAM, name: "react" },
    { op: "action", resource: PULL_REQUEST_SOURCE, name: "reactToPullRequestComment" },
  ],
  reply: [
    { op: "action", resource: WORKFLOW_DIAGRAM, name: "reply" },
    { op: "action", resource: PULL_REQUEST_SOURCE, name: "replyToPullRequest" },
  ],
  edit: [
    { op: "action", resource: WORKFLOW_DIAGRAM, name: "edit" },
    { op: "action", resource: PULL_REQUEST_SOURCE, name: "editPullRequestComment" },
  ],
  permission: [{ op: "action", resource: PULL_REQUEST_SOURCE, name: "accountPermission" }],
} as const;

/**
 * The comment source a task's comment came from, by the name its `source` field holds: the one place that knows which
 * sources there are. A provider's source reaches only the instance the run's resource is bound to. Every step reads and
 * writes comments through what this answers, never through a source itself.
 */
export const commentSourceOf = function* (task: {
  readonly fields: { readonly source: string };
  readonly resources: Readonly<Record<string, BoundResource>>;
}): Effect.fn.Return<ICommentSource<SourceFailure>, string, WorkflowComments.WorkflowComments | Resources.Resources> {
  const { source } = task.fields;
  if (source === WORKFLOW_DIAGRAM) return workflowDiagramSource(yield* WorkflowComments.WorkflowComments);
  if (source === PULL_REQUEST_SOURCE) {
    const bound = yield* Effect.fromOption(Record.get(task.resources, source), () => `the run was given no ${source} to read comments from`);
    return pullRequestSource({ calls: yield* Resources.Resources, bound });
  }
  return yield* Effect.fail(`no comment source is named ${source}`);
};
