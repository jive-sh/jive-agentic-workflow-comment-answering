import { commentTask } from "./task"

/**
 * The workflow's settings; its flow is workflows/comment-answering.bpmn. One agent and one code step run at once to
 * start: each comment needs one agent run, and a second comment waits in Answer's queue rather than starting a run that
 * can't progress.
 */
export const commentAnswering = {
  task: commentTask,
  endStates: ["answered", "planned", "ignored", "done", "workStopped", "alreadyApproved", "unanswered", "failed"],
  budgets: { agents: 1, cpu: 1 },
} as const
