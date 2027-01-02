import { Workflow } from "@jive-sh/workflow-platform";
import { Array, Effect, Option, pipe } from "effect";
import { decide as decideComment } from "../rules";
import { commentSourceOf, SOURCE_EFFECTS, SOURCE_RESOURCES, SOURCE_SERVICES, type SourceFailure } from "../sources";
import type { ICommentSource } from "../sources/comment-source";
import type { CommentFields } from "../task";
import { RETRIES, step } from "./shared";

/**
 * What Decide ends a task in, with its comment read from `source`: by the approval rule of `decide` in `rules.ts` and that
 * source's rules, an answer from the agent, nothing (an agent's own post, an untagged comment where a tag is needed, a
 * comment by someone the source doesn't let ask, a reaction that approves no plan, approval by no one the source lets
 * approve, or a comment that isn't on what this workflow is bound to), or approval of a plan, which it records in `plan`.
 * A plan already taken up is approved again here, and Acknowledge ends the task `alreadyApproved`. Who may ask is asked
 * before the agent is.
 */
export const decideOn = function* (input: {
  readonly task: { readonly fields: Pick<CommentFields, "comment" | "event"> };
  readonly source: ICommentSource<SourceFailure>;
}) {
  const { task, source } = input;
  const notForAgent = (why: string) => pipe(Workflow.outcome("notForAgent"), Workflow.withNote(`not for the agent: ${why}`));
  const found = yield* pipe(
    Effect.gen(() => source.read({ comment: task.fields.comment })),
    Effect.map((conversation) => ({ kind: "read" as const, conversation })),
    Effect.catchTag("CommentElsewhere", (elsewhere) => Effect.succeed({ kind: "elsewhere" as const, why: elsewhere.why })),
  );
  if (found.kind === "elsewhere") return notForAgent(found.why);
  const read = found.conversation;
  const decision = decideComment({ event: task.fields.event, comment: read.comment, comments: read.comments, rules: source.rules });
  switch (decision.kind) {
    case "forAgent":
      // Before anything is posted or any agent asked: where only some may ask, anyone else's comment ends here.
      if (!(yield* source.mayAsk({ account: decision.asker }))) return notForAgent(`${decision.asker} may not ask the agent here`);
      return Workflow.outcome("forAgent");
    case "notForAgent":
      return notForAgent(decision.why);
    case "approves": {
      // Each account is asked once, and only until one may approve: one approval is enough.
      const maybeApprover = yield* Effect.findFirst(Array.dedupe(decision.approvers), (account) => Effect.gen(() => source.mayApprove({ account })));
      if (Option.isNone(maybeApprover)) return notForAgent(`no one who may approve the plan ${decision.plan} approved it`);
      return pipe(
        Workflow.outcome("approves"),
        Workflow.withFields({ plan: Option.some(decision.plan) }),
        Workflow.withNote(`approves the plan ${decision.plan}`),
      );
    }
  }
};

/** DECIDE: reads the comment and its conversation from the task's own source and says what it asks (`decideOn`). */
export const decide = step.code({
  ...Workflow.STEP_DEFAULTS,
  maybeActivity: Option.some({
    ...Workflow.ACTIVITY_DEFAULTS,
    title: "Route the comment",
    description: "Read the conversation and check whether the comment requests a reply or approves a plan.",
    maybeQuestion: Option.some("What needs a response?"),
    effects: [...SOURCE_EFFECTS.read, ...SOURCE_EFFECTS.permission],
  }),
  endStates: ["forAgent", "notForAgent", "approves", "failed"],
  access: { ...Workflow.NO_ACCESS, services: [...SOURCE_SERVICES], resources: [...SOURCE_RESOURCES] },
  maybeRetries: Option.some(RETRIES),
  run: function* (task) {
    return yield* decideOn({ task, source: yield* commentSourceOf(task) });
  },
});
