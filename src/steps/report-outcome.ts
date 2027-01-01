import { FileStore, WorkflowComments, Workflow } from "@jive-sh/workflow-platform";
import { Effect, Option, pipe } from "effect";
import { outcomeText, whyWorkStopped } from "../rules";
import { RETRIES, readTaskFile, step, WORK_FILE, workReportOf } from "./shared";

/**
 * REPORT OUTCOME: the only writer of the acknowledgement after Acknowledge posts it. Work that Check work passed turns it
 * into "🤖: Done in <link>" and what was done. Work that stopped turns it into why (`whyWorkStopped`): Check work gave up
 * on the report, or Work's runs failed as often as they may, so the conversation never says "working on it" for work
 * that stopped. It edits the one acknowledgement, so a run tried again leaves the same post with the same words.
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
    const why = whyWorkStopped({ taskId: task.taskId, notes: task.notes, maybeWorkProblems: task.fields.workProblems, tries: RETRIES.limit });
    yield* comments.edit({ comment: acknowledgement, text: outcomeText({ kind: "failed", why }) });
    return pipe(Workflow.outcome("stopped"), Workflow.withNote(`stopped: ${why}`));
  },
});
