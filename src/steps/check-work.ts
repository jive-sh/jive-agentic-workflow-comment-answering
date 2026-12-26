import { FileStore, Workflow } from "@jive-sh/workflow-platform";
import { Effect, Option, Result, pipe } from "effect";
import { workReportProblems } from "../rules";
import { readTaskFile, step, WORK_FILE, workReportOf } from "./shared";

/**
 * CHECK WORK: the verifier of Work's report, apart from the agent that wrote it. A report that says what was done and
 * links one https address where a person sees it goes on; any other goes back to Work with why, on the line `again`, which
 * the diagram caps at two travels, so the third that fails ends `givenUp`. It records which in `workResult`, and why in
 * `workProblems`.
 */
export const checkWork = step.code({
  ...Workflow.STEP_DEFAULTS,
  maybeActivity: Option.some({
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Check the report",
    description: "Verify that the report describes the result and links to it.",
    maybeQuestion: Option.some("Does the report pass?"),
  }),
  endStates: ["ok", "again", "givenUp"],
  access: { ...Workflow.NO_ACCESS, services: [FileStore.FileStore] },
  run: function* (task) {
    const words = yield* readTaskFile({ files: task.files, name: WORK_FILE });
    const parsed = yield* Effect.result(workReportOf(words));
    const problems = Result.isSuccess(parsed) ? workReportProblems(parsed.success) : [parsed.failure];
    if (problems.length === 0)
      return pipe(Workflow.outcome("ok"), Workflow.withFields({ workResult: Option.some("done" as const), workProblems: Option.none() }));
    // A third report that fails leaves through givenUp, as the platform decides; Report outcome then says why.
    const why = problems.join("; ");
    return pipe(
      Workflow.outcome("again"),
      Workflow.withFields({ workResult: Option.some("failed" as const), workProblems: Option.some(why) }),
      Workflow.withNote(why),
    );
  },
});
