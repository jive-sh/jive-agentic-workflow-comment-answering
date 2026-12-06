import { FileStore } from "@jive-sh/workflow-platform"
import { Effect, Result } from "effect"
import { draftProblems, MOST_DRAFTS } from "../rules"
import { DRAFT_FILE, draftOf, readTaskFile, step } from "./shared"

/**
 * CHECK REPLY: the verifier of Answer's draft, apart from the agent that wrote it. A draft that holds one answer or one
 * plan, fits a reply and hands nothing back to the agent goes on to be posted. Any other goes back to Answer with why,
 * at most `MOST_DRAFTS` drafts in all; then the comment is left unanswered, with its 👀 still on it to say so.
 */
export const checkReply = step.code({
  endStates: ["ok", "again", "givenUp"],
  access: { services: [FileStore.FileStore] },
  run: function* (task) {
    const drafts = task.fields.drafts + 1
    const words = yield* readTaskFile({ files: task.files, name: DRAFT_FILE })
    const parsed = yield* Effect.result(draftOf(words))
    const problems = Result.isSuccess(parsed) ? draftProblems(parsed.success) : [parsed.failure]
    if (problems.length === 0 && Result.isSuccess(parsed)) {
      return { endState: "ok" as const, fields: { drafts, replyKind: parsed.success.kind } }
    }
    const why = problems.join("; ")
    return drafts < MOST_DRAFTS
      ? { endState: "again" as const, fields: { drafts }, note: why }
      : { endState: "givenUp" as const, fields: { drafts }, note: `gave up after ${drafts} drafts: ${why}` }
  },
})
