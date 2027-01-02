import type { ModelGroups } from "@jive-sh/workflow-platform";
import { DOCUMENT_SOURCE } from "./sources/document";
import { PULL_REQUEST_SOURCE } from "./sources/pull-request";
import { commentTask } from "./task";

const writer = { provider: "agentic", type: "generative-inference", permissions: ["generate"] } as const;
const resources = {
  writer1: writer,
  writer2: writer,
  writer3: writer,
  writer4: writer,
  styleJudge: { provider: "classifier", type: "classifier", permissions: ["classify"] },
  /** The repository whose pull requests' conversations the agent answers: it reads them and who may push, and posts and reacts in them. */
  [PULL_REQUEST_SOURCE]: { provider: "git-host", type: "repository", permissions: ["read", "comment"] },
  /** The document whose comments the agent answers: it reads their conversations, and replies in them; it never changes the document's text. */
  [DOCUMENT_SOURCE]: { provider: "document", type: "document", permissions: ["read", "comment"] },
} as const;

/** Only the ten-step definition requires these resources. The installer supplies each connector binding. */
const modelGroups = {
  drafting: {
    kind: "agent",
    title: "Replies and approved work",
    choices: [
      { resource: "writer1", model: "claude-opus-5-5" },
      { resource: "writer2", model: "claude-opus-5-5" },
      { resource: "writer3", model: "claude-opus-5-5" },
      { resource: "writer4", model: "gpt-6.2-sol" },
    ],
  },
  checking: {
    kind: "decision",
    title: "Style review",
    choices: [{ resource: "styleJudge", model: "jev-latest" }],
  },
} as const satisfies ModelGroups<typeof resources>;

export const commentAnswering = {
  task: commentTask,
  endStates: ["answered", "planned", "ignored", "done", "workStopped", "alreadyApproved", "notAcknowledged", "unanswered", "failed"],
  budgets: { agents: 1, cpu: 1 },
  resources,
  modelGroups,
} as const;
