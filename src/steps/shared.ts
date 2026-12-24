import { FileStore, Workflow } from "@jive-sh/workflow-platform"
import { Effect, Schema } from "effect"
import type { Draft, WorkReport } from "../rules"
import { commentAnswering } from "../comment-answering"

/** The steps' builder: it types each step's run by the services its `access` lists. */
export const step = Workflow.stepsOf(commentAnswering.task, commentAnswering.modelGroups)

/**
 * How a run that fails (the organization's server or the agent's provider unreachable) is tried again before it parks
 * at `failed`: three times, a minute apart.
 */
export const RETRIES = { limit: 3, delayMs: 60_000, giveUp: "failed" as const }

export const DRAFT_FILE = "reply.json"
export const WORK_FILE = "work.json"

/** The classifier Check style asks, by the name the workflow declares it under; the organization binds it to a model. */
export const STYLE_JUDGE = commentAnswering.modelGroups.checking.choices[0].resource

const DraftJson = Schema.fromJsonString(Schema.Struct({ kind: Schema.Literals(["answer", "plan"]), text: Schema.String }))

/** The JSON object in a model's reply, which may be wrapped in words or a fence. Pure. */
export const jsonIn = (text: string): string => text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)

/** The draft in the agent's words, or why they hold none. */
export const draftOf = (words: string): Effect.Effect<Draft, string> =>
  Effect.mapError(Schema.decodeUnknownEffect(DraftJson)(jsonIn(words)), () => 'the reply was not one JSON object {"kind": "answer" | "plan", "text": "..."}')

const WorkJson = Schema.fromJsonString(Schema.Struct({ summary: Schema.String, link: Schema.String }))

/** The work report in the agent's words, or why they hold none. */
export const workReportOf = (words: string): Effect.Effect<WorkReport, string> =>
  Effect.mapError(Schema.decodeUnknownEffect(WorkJson)(jsonIn(words)), () => 'the report was not one JSON object {"summary": "...", "link": "https://..."}')

/** The text of a task file, read through the organization's file store. */
export const readTaskFile = function* (input: { readonly files: ReadonlyArray<{ readonly name: string; readonly ref: string }>; readonly name: string }) {
  const file = input.files.find((one) => one.name === input.name)
  if (file === undefined) return yield* Effect.fail(`the task has no ${input.name}`)
  const store = yield* FileStore.FileStore
  return new TextDecoder().decode(yield* store.read(file))
}
