import { FileStore, Workflow } from "@jive-sh/workflow-platform";
import { Effect, Option, pipe } from "effect";
import { outcomeText, PLAN_EDITED, PLAN_EDITED_WHILE_WORKING, whyWorkStopped } from "../rules";
import { commentSourceOf, SOURCE_EFFECTS, SOURCE_RESOURCES, SOURCE_SERVICES } from "../sources";
import { RETRIES, readTaskFile, step, WORK_FILE, workReportOf } from "./shared";

/**
 * REPORT OUTCOME: the only writer of the acknowledgement after Acknowledge posts it. Work that Check work passed turns it
 * into "🤖: Done in <link>" and what was done. Work that stopped turns it into why (`whyWorkStopped`): Check work gave up
 * on the report, or Work's runs failed as often as they may, whose error it shows only where the task's source shows
 * errors (`showsErrors`), so the conversation never says "working on it" for work that stopped. It edits the one
 * acknowledgement, so a run tried again leaves the same post with the same words. A plan Work found edited turns it into
 * that the plan was edited and nobody approved what it says now, or, when Work found it edited between two passes, that
 * the work stopped and some of it may already be done (`PLAN_EDITED_WHILE_WORKING`).
 */
export const reportOutcome = step.code({
  ...Workflow.STEP_DEFAULTS,
  maybeActivity: Option.some({
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Report the outcome",
    description: "Update the acknowledgement with the result or the reason work stopped.",
    maybeQuestion: Option.some("How did the work end?"),
    effects: [...SOURCE_EFFECTS.edit],
  }),
  endStates: ["done", "stopped", "failed"],
  access: { ...Workflow.NO_ACCESS, services: [...SOURCE_SERVICES, FileStore.FileStore], resources: [...SOURCE_RESOURCES] },
  maybeRetries: Option.some(RETRIES),
  run: function* (task) {
    const acknowledgement = yield* Effect.fromOption(task.fields.acknowledgement, () => "Report outcome has no acknowledgement to edit");
    const source = yield* commentSourceOf(task);
    if (Option.contains(task.fields.workResult, "done")) {
      const report = yield* workReportOf(yield* readTaskFile({ files: task.files, name: WORK_FILE }));
      yield* source.edit({ comment: acknowledgement, text: outcomeText({ kind: "done", report }) });
      return pipe(Workflow.outcome("done"), Workflow.withNote(`done in ${report.link}`));
    }
    if (Option.contains(task.fields.workResult, "planEdited")) {
      yield* source.edit({ comment: acknowledgement, text: PLAN_EDITED });
      return pipe(Workflow.outcome("stopped"), Workflow.withNote("stopped: the plan was edited after it was posted"));
    }
    if (Option.contains(task.fields.workResult, "planEditedWhileWorking")) {
      yield* source.edit({ comment: acknowledgement, text: PLAN_EDITED_WHILE_WORKING });
      return pipe(Workflow.outcome("stopped"), Workflow.withNote("stopped: the plan was edited while it was being carried out"));
    }
    const why = whyWorkStopped({
      taskId: task.taskId,
      notes: task.notes,
      maybeWorkProblems: task.fields.workProblems,
      tries: RETRIES.limit,
      showsErrors: source.showsErrors,
    });
    yield* source.edit({ comment: acknowledgement, text: outcomeText({ kind: "failed", why }) });
    return pipe(Workflow.outcome("stopped"), Workflow.withNote(`stopped: ${why}`));
  },
});
