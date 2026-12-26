import { FileStore } from "@jive-sh/workflow-platform";
import { Effect, Option, Result } from "effect";
import { workReportProblems } from "../rules";
import { readTaskFile, step, WORK_FILE, workReportOf } from "./shared";

/**
 * CHECK WORK: the verifier of Work's report, apart from the agent that wrote it. A report that says what was done and
 * links one https address where a person sees it goes on; any other goes back to Work with why, on the line `again`, which
 * the diagram caps at two travels, so the third that fails ends `givenUp`. It records which in `workResult`, and why in
 * `workProblems`.
 */
export const checkWork = step.code({
  activity: {
    title: "Check the report",
    description: "Verify that the report describes the result and links to it.",
    question: "Does the report pass?",
  },
  endStates: ["ok", "again", "givenUp"],
  access: { services: [FileStore.FileStore] },
  run: function* (task) {
    const words = yield* readTaskFile({ files: task.files, name: WORK_FILE });
    const parsed = yield* Effect.result(workReportOf(words));
    const problems = Result.isSuccess(parsed) ? workReportProblems(parsed.success) : [parsed.failure];
    if (problems.length === 0) return { endState: "ok" as const, fields: { workResult: Option.some("done" as const), workProblems: Option.none() } };
    // A third report that fails leaves through givenUp, as the platform decides; Report outcome then says why.
    const why = problems.join("; ");
    return { endState: "again" as const, fields: { workResult: Option.some("failed" as const), workProblems: Option.some(why) }, note: why };
  },
});
