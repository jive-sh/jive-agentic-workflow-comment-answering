import type { ResourceDeclaration } from "@jive-sh/workflow-platform"
import { STYLE_JUDGE } from "./steps/shared"
import { commentTask } from "./task"

const styleJudge = { provider: "classifier", type: "classifier", permissions: ["classify"] } satisfies ResourceDeclaration

/**
 * The workflow's settings; its flow is workflows/comment-answering.bpmn. One agent and one code step run at once to
 * start: each comment needs one agent run, and a second comment waits in Answer's queue rather than starting a run that
 * can't progress. It declares the classifier Check style asks, which the organization binds to a model such as
 * TypeSafe's Jev.
 */
export const commentAnswering = {
  task: commentTask,
  endStates: ["answered", "planned", "ignored", "done", "workStopped", "alreadyApproved", "unanswered", "failed"],
  budgets: { agents: 1, cpu: 1 },
  resources: { [STYLE_JUDGE]: styleJudge },
} as const
