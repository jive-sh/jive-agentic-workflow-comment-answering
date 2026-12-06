import { AgentRunner, FileStore, type GraphLine, type LineEnd, lineOutOfStep, type TaskFile, Tasks, type Travelled, WorkflowComments } from "@jive-sh/workflow-platform"
import { Effect, Layer, Option, Schema } from "effect"
import { commentAnswering } from "../generated/commentAnswering"
import type { CommentFields } from "../task"

type Comment = WorkflowComments.WorkflowComment

/**
 * A source's comments in memory, behaving as the organization's server does: one reply per conversation and key, a
 * reaction put on or taken off once, and an edit only of the agent's own reply. It records every write.
 */
export class FakeComments implements WorkflowComments.IWorkflowComments {
  readonly comments: Array<Comment & { readonly conversation: string; readonly key?: string }> = [];
  readonly writes: Array<string> = []
  private next = 1

  constructor(readonly place = { workflow: "skillRefinement", version: { kind: "current" } as const, element: "step:judge", link: "https://jive.sh/comments", graph: { name: "skillRefinement" } }) {}

  /** A person's comment, or an agent's post, in the conversation `conversation` (a new one when absent). */
  add(input: { readonly author: Comment["author"]; readonly text: string; readonly conversation?: string }): string {
    const id = `c${this.next++}`
    this.comments.push({ id, author: input.author, text: input.text, createdAt: this.next, reactions: [], conversation: input.conversation ?? id })
    return id
  }

  personReacts(input: { readonly comment: string; readonly emoji: string }) {
    const comment = this.find(input.comment)
    this.replace({ ...comment, reactions: [...comment.reactions, { emoji: input.emoji, by: { kind: "person", account: "alex" } }] })
  }

  find(id: string) {
    const comment = this.comments.find((one) => one.id === id)
    if (comment === undefined) throw new Error(`no comment ${id}`)
    return comment
  }

  private replace(comment: FakeComments["comments"][number]) {
    this.comments[this.comments.findIndex((one) => one.id === comment.id)] = comment
  }

  *get(input: { readonly comment: string }) {
    const comment = this.find(input.comment)
    const strip = ({ conversation: _conversation, key: _key, ...rest }: FakeComments["comments"][number]): Comment => rest
    return {
      place: this.place,
      conversation: comment.conversation,
      comment: strip(comment),
      comments: this.comments.filter((one) => one.conversation === comment.conversation).map(strip),
    }
  }

  *react(input: { readonly comment: string; readonly agent: string; readonly emoji: string; readonly on: boolean }) {
    const comment = this.find(input.comment)
    const has = comment.reactions.some((r) => r.emoji === input.emoji && r.by.kind === "agent" && r.by.agent === input.agent)
    if (has === input.on) return
    this.writes.push(`${input.on ? "react" : "unreact"} ${input.emoji} ${input.comment}`)
    this.replace({
      ...comment,
      reactions: input.on
        ? [...comment.reactions, { emoji: input.emoji, by: { kind: "agent", agent: input.agent } }]
        : comment.reactions.filter((r) => !(r.emoji === input.emoji && r.by.kind === "agent" && r.by.agent === input.agent)),
    })
  }

  *reply(input: { readonly conversation: string; readonly agent: string; readonly text: string; readonly key: string }) {
    const before = this.comments.find((one) => one.conversation === input.conversation && one.key === input.key)
    if (before !== undefined) return { comment: before.id, created: false }
    const id = `c${this.next++}`
    this.comments.push({ id, author: { kind: "agent", agent: input.agent, workflow: "commentAnswering", run: "run" }, text: input.text, createdAt: this.next, reactions: [], conversation: input.conversation, key: input.key })
    this.writes.push(`reply ${id}`)
    return { comment: id, created: true }
  }

  *edit(input: { readonly comment: string; readonly text: string }) {
    const comment = this.find(input.comment)
    if (comment.author.kind !== "agent") return yield* Effect.fail(new WorkflowComments.WorkflowCommentsCallFailed({ call: "edit", cause: "not the agent's" }))
    this.writes.push(`edit ${input.comment}`)
    this.replace({ ...comment, text: input.text, editedAt: this.next++ })
  }
}

/** An agent that answers each call with the next of `outputs`, recording what it was asked. */
export class ScriptedAgent implements AgentRunner.IAgentRunner {
  readonly asked: Array<AgentRunner.AgentRunInput> = []
  constructor(private readonly outputs: ReadonlyArray<string>) {}
  *run(input: AgentRunner.AgentRunInput) {
    this.asked.push(input)
    const output = this.outputs[Math.min(this.asked.length - 1, this.outputs.length - 1)] ?? ""
    return {
      output,
      agent: "scripted",
      transcript: { name: "transcript.json", ref: "t" },
      stoppedAtTurnLimit: false,
      spend: { fresh: 0, cacheWrite: 0, cacheRead: 0, output: 0, requests: 1, costUsd: 0 },
    }
  }
}

class MemoryFiles implements FileStore.IFileStore {
  private readonly bytes = new Map<string, Uint8Array>()
  private next = 1;
  *write(input: { readonly name: string; readonly bytes: Uint8Array }) {
    const ref = `f${this.next++}`
    this.bytes.set(ref, input.bytes)
    return { name: input.name, ref }
  }
  *read(file: TaskFile) {
    const found = this.bytes.get(file.ref)
    if (found === undefined) return yield* Effect.fail(new FileStore.FileStoreError({ file: file.name, cause: "missing" }))
    return found
  }
}

/**
 * One task through the compiled workflow in memory: each step's own code runs on the fakes, and the platform's own
 * `lineOutOfStep` decides what comes next from the workflow's lines, their limits included. `runTwice` runs a step's code twice in a row, as a run whose report was
 * lost is run again, to show it writes nothing twice.
 */
export const runTask = async (input: {
  readonly comments: FakeComments
  readonly agent: ScriptedAgent
  readonly fields: Pick<CommentFields, "source" | "comment" | "event">
  readonly runTwice?: string
  /** Other tasks of the workflow, as `Tasks.find` reads them: each matched by every field its `where` names. */
  readonly otherTasks?: ReadonlyArray<Tasks.FoundTask>
  /** Runs before a step's code, as another task acting in between would. */
  readonly beforeStep?: (step: string) => void
}) => {
  const files = new MemoryFiles()
  const layer = Layer.mergeAll(
    Layer.succeed(WorkflowComments.WorkflowComments, input.comments),
    Layer.succeed(AgentRunner.AgentRunner, input.agent),
    Layer.succeed(FileStore.FileStore, files),
    Layer.succeed(Tasks.Tasks, {
      *find(query) {
        const where = Object.entries(query.where ?? {})
        return (input.otherTasks ?? []).filter((one) => where.every(([key, value]) => (one.fields as Record<string, unknown>)[key] === value)).slice(0, query.limit)
      },
    }),
  )
  const decodeFields = Schema.decodeUnknownSync(commentAnswering.task.fields)
  let fields = decodeFields(input.fields)
  let taskFiles: Array<TaskFile> = []
  const notes: Array<{ workflow: string; step: string; note: string; at: number }> = []
  const trace: Array<string> = []
  const lines: ReadonlyArray<GraphLine> = commentAnswering.graph.lines
  let at: LineEnd = lines.find((line) => "event" in line.from)!.to
  let travelled: Travelled = []
  for (let turn = 0; turn < 50 && "step" in at; turn++) {
    const name: string = at.step
    const step = commentAnswering.runnableSteps[name]!
    trace.push(name)
    input.beforeStep?.(name)
    const run = (): Promise<{ endState: string; fields?: Partial<CommentFields>; files?: ReadonlyArray<{ name: string; bytes: Uint8Array }>; note?: string }> =>
      Effect.runPromise(
        Effect.provide(
          Effect.gen(() => step.run({ taskId: "task-1", fields, files: taskFiles, notes, lastFingerprint: Option.none() })),
          layer,
        ) as Effect.Effect<{ endState: string; fields?: Partial<CommentFields>; files?: ReadonlyArray<{ name: string; bytes: Uint8Array }>; note?: string }, unknown, never>,
      )
    if (input.runTwice === name) await run()
    const outcome = await run()
    if (outcome.fields !== undefined) fields = { ...fields, ...outcome.fields }
    for (const file of outcome.files ?? []) {
      const written = await Effect.runPromise(Effect.gen(() => files.write(file)))
      taskFiles = [...taskFiles.filter((one) => one.name !== file.name), written]
    }
    if (outcome.note !== undefined) notes.push({ workflow: "commentAnswering", step: name, note: outcome.note, at: turn })
    const next = lineOutOfStep({ graph: commentAnswering.graph, step: name, endState: outcome.endState, travelled })
    if (Option.isNone(next)) throw new Error(`no line out of ${name} for ${outcome.endState}`)
    if (Option.isSome(next.value.limitReached)) notes.push({ workflow: "commentAnswering", step: name, note: `ended ${next.value.endState}: line ${next.value.limitReached.value.id} reached its limit`, at: turn })
    travelled = [...next.value.travelled]
    at = next.value.line.to
  }
  if (!("end" in at)) throw new Error("the task never ended")
  return { end: at.end, trace, fields, notes }
}
