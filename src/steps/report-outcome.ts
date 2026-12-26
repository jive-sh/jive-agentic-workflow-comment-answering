import { FileStore, WorkflowComments, Workflow } from "@jive-sh/workflow-platform";
import { Effect, Option, pipe } from "effect";
import { outcomeText } from "../rules";
import { RETRIES, readTaskFile, step, WORK_FILE, workReportOf } from "./shared";

/**
 * REPORT OUTCOME: the only writer of the acknowledgement after Acknowledge posts it. Work that Check work passed turns it
 * into "🤖: Done in <link>" and what was done; work it gave up on turns it into why the plan wasn't carried out, from
 * Check work's `workProblems`, so the conversation never says "working on it" for work that stopped.
 */
export const reportOutcome = step.code({
  ...Workflow.STEP_DEFAULTS,
  maybeActivity: Option.some({
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Report the outcome",
    description: "Update the acknowledgement with the result or the reason work stopped.",
    maybeQuestion: Option.some("How did the work end?"),
    effects: [{ op: "action", resource: "workflow-diagram", name: "edit" }],
  }),
  endStates: ["done", "stopped", "failed"],
  access: { ...Workflow.NO_ACCESS, services: [WorkflowComments.WorkflowComments, FileStore.FileStore] },
  maybeRetries: Option.some(RETRIES),
  run: function* (task) {
    const acknowledgement = yield* Effect.fromOption(task.fields.acknowledgement, () => "Report outcome has no acknowledgement to edit");
    const comments = yield* WorkflowComments.WorkflowComments;
    if (Option.contains(task.fields.workResult, "done")) {
      const report = yield* workReportOf(yield* readTaskFile({ files: task.files, name: WORK_FILE }));
      yield* comments.edit({ comment: acknowledgement, text: outcomeText({ kind: "done", report }) });
      return pipe(Workflow.outcome("done"), Workflow.withNote(`done in ${report.link}`));
    }
    const why = Option.getOrElse(task.fields.workProblems, () => "the work report never passed its check");
    yield* comments.edit({ comment: acknowledgement, text: outcomeText({ kind: "failed", why }) });
    return pipe(Workflow.outcome("stopped"), Workflow.withNote(`stopped: ${why}`));
  },
});
