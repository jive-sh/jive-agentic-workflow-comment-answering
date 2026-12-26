import { FileStore } from "@jive-sh/workflow-platform";
import { Effect, Option, Result } from "effect";
import { draftProblems } from "../rules";
import { DRAFT_FILE, draftOf, readTaskFile, step } from "./shared";

/**
 * CHECK REPLY: the verifier of Answer's draft, apart from the agent that wrote it. A draft that holds one answer or one
 * plan, fits a reply and hands nothing back to the agent goes on to be posted. Any other goes back to Answer with why, on
 * the line `again`, which the diagram caps at two travels: the third draft that fails ends `givenUp` instead, and the
 * comment is left unanswered, with its 👀 still on it to say so.
 */
export const checkReply = step.code({
  activity: {
    title: "Check the reply",
    description: "Check that the draft contains one answer or plan and fits the reply limit.",
    question: "Does the draft pass?",
  },
  endStates: ["ok", "again", "givenUp"],
  access: { services: [FileStore.FileStore] },
  run: function* (task) {
    const words = yield* readTaskFile({ files: task.files, name: DRAFT_FILE });
    const parsed = yield* Effect.result(draftOf(words));
    const problems = Result.isSuccess(parsed) ? draftProblems(parsed.success) : [parsed.failure];
    if (problems.length === 0 && Result.isSuccess(parsed)) return { endState: "ok" as const, fields: { replyKind: Option.some(parsed.success.kind) } };
    return { endState: "again" as const, note: problems.join("; ") };
  },
});
