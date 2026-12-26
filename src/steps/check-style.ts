import { FileStore, Resources, Workflow } from "@jive-sh/workflow-platform";
import { Effect, Option, pipe } from "effect";
import { classifierClient } from "jive-resource-provider-classifier/client/index.ts";
import { bulletProblems } from "../rules";
import { styleProblems, styleQuestions } from "../style-questions";
import { DRAFT_FILE, draftOf, RETRIES, readTaskFile, STYLE_JUDGE, step } from "./shared";

/**
 * CHECK STYLE: holds a draft Check reply passed to the style guide. Code counts each bullet's sentences; Jev judges
 * each part of the reply for whether the person needs it, whether it reads plainly and whether it links what it names,
 * and the whole reply for whether it could be shorter. A draft that passes goes on to be posted. Any other goes back to
 * Answer with one reason per failure, on the line `again`, which the diagram caps at two travels: the third draft that
 * fails ends `givenUp`, and the comment is left unanswered.
 */
export const checkStyle = step.decision({
  ...Workflow.STEP_DEFAULTS,
  modelGroup: "checking",
  activity: {
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Check style",
    description: "Check sentence counts and ask the configured classifier to evaluate the writing.",
    maybeQuestion: Option.some("Does the draft meet the style guide?"),
    effects: [{ op: "action", resource: STYLE_JUDGE, name: "classify" }],
  },
  endStates: ["ok", "again", "givenUp", "failed"],
  access: { ...Workflow.NO_ACCESS, services: [FileStore.FileStore, Resources.Resources] },
  maybeRetries: Option.some(RETRIES),
  run: function* (task) {
    const { resource } = yield* Effect.fromOption(task.maybeModelChoice, () => "Check style requires a selected classifier");
    const draft = yield* draftOf(yield* readTaskFile({ files: task.files, name: DRAFT_FILE }));
    const text = draft.text.trim();
    const judged = yield* classifierClient({ resource }).ask({ state: { reply: text }, questions: styleQuestions(text) });
    const problems = [...bulletProblems(text), ...(yield* styleProblems({ text, answers: judged.answers }))];
    if (problems.length === 0) return Workflow.outcome("ok");
    return pipe(Workflow.outcome("again"), Workflow.withNote(problems.join("; ")));
  },
});
