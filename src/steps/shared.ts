import { FileStore, Workflow } from "@jive-sh/workflow-platform";
import { Array, Effect, Option, pipe, Schema, String } from "effect";
import { commentAnswering } from "../comment-answering";

/** The steps' builder: it types each step's run by the services its `access` lists. */
export const step = Workflow.stepsWithModelsOf(commentAnswering.task, commentAnswering.modelGroups);

/**
 * How a run that fails (the organization's server or the agent's provider unreachable) is tried again before it parks
 * at `failed`: three times, a minute apart.
 */
export const RETRIES = { limit: 3, delayMs: 60_000, giveUp: "failed" as const };

export const DRAFT_FILE = "reply.json";
export const WORK_FILE = "work.json";

/** The classifier Check style asks, by the name the workflow declares it under; the organization binds it to a model. */
export const STYLE_JUDGE = commentAnswering.modelGroups.checking.choices[0].resource;

/** Reads the one JSON object a model was asked for, which it may wrap in words or a fence, or fails with `problem`, which the model is told. */
const readerOf =
  <A>({ schema, problem }: { readonly schema: Schema.Codec<A, string>; readonly problem: string }) =>
  (words: string) =>
    pipe(
      Option.all({ start: String.indexOf("{")(words), end: String.lastIndexOf("}")(words) }),
      Option.map(({ start, end }) => words.slice(start, end + 1)),
      Effect.fromOption,
      Effect.flatMap(Schema.decodeEffect(schema)),
      Effect.mapError(() => problem),
    );

/** The draft in the agent's words, or why they hold none. */
export const draftOf = readerOf({
  schema: Schema.fromJsonString(Schema.Struct({ kind: Schema.Literals(["answer", "plan"]), text: Schema.String })),
  problem: 'the reply was not one JSON object {"kind": "answer" | "plan", "text": "..."}',
});

/** The work report in the agent's words, or why they hold none. */
export const workReportOf = readerOf({
  schema: Schema.fromJsonString(Schema.Struct({ summary: Schema.String, link: Schema.String })),
  problem: 'the report was not one JSON object {"summary": "...", "link": "https://..."}',
});

/** The text of a task file, read through the organization's file store. */
export const readTaskFile = function* (input: { readonly files: ReadonlyArray<{ readonly name: string; readonly ref: string }>; readonly name: string }) {
  const file = yield* Effect.fromOption(
    Array.findFirst(input.files, (one) => one.name === input.name),
    () => `the task has no ${input.name}`,
  );
  const store = yield* FileStore.FileStore;
  return new TextDecoder().decode(yield* store.read(file));
};
