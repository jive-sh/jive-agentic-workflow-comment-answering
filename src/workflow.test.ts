/** One comment through the whole workflow, on fakes of the services its steps declare. */
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { activityOfGraph, firstAvailableModel, jev, problemsOf } from "@jive-sh/workflow-platform"
import { commentAnswering } from "./generated/workflows"
import { commentAnswering as original } from "./generated/v04/generated/workflows"
import { withoutStyleJudge } from "./index"
import { STYLE_JUDGE } from "./steps/shared"
import { FakeComments, runTask, ScriptedAgent, ScriptedJev } from "./testing/harness"

const ALEX = { kind: "person", account: "alex" } as const

test("the diagram distinguishes unbound model requirements from connector display names", () => {
  const activity = activityOfGraph(commentAnswering.graph, { [STYLE_JUDGE]: jev })
  expect(activity.inputs).toMatchObject([{ name: "event", resource: "workflow-diagram", eventTypes: ["comment", "reaction"] }])
  const step = (id: string) => activity.steps.find(one => one.id === id)
  expect(step("answer")?.kind).toBe("agent")
  expect(step("checkReply")?.kind).toBe("code")
  expect(step("checkStyle")).toMatchObject({ kind: "decision", modelGroup: "checking", models: [{ ...jev, name: "jev-latest" }] })
  const unbound = activityOfGraph(commentAnswering.graph)
  expect(unbound.steps.find(one => one.id === "checkStyle")?.models).toEqual([{ kind: "classification", icon: "", name: "jev-latest" }])
  expect(unbound.modelGroups?.["drafting"]?.choices).toEqual([
    { icon: "", name: "claude-opus-5-5" }, { icon: "", name: "claude-opus-5-5" },
    { icon: "", name: "claude-opus-5-5" }, { icon: "", name: "gpt-6.2-sol" },
  ])
  expect(activity.edges.find(edge => edge.from === "checkStyle" && edge.to === "answer")?.guard).toBe("Revise the style")
  expect(step("reportOutcome")?.effects).toEqual([{ op: "action", resource: "workflow-diagram", name: "edit" }])
})

test("each compiled input and outcome has one named queue, including failures and retries", () => {
  const { graph, runnableSteps } = commentAnswering
  expect(problemsOf(graph)).toEqual([])
  expect(graph.lines.find(line => "event" in line.from)?.guard).toBe("Comment or reaction received")
  for (const step of graph.steps) {
    expect(step.endStates.length).toBeGreaterThan(0)
    for (const outcome of step.endStates) {
      const lines = graph.lines.filter(({ from }) => "step" in from && from.step === step.id && from.endState === outcome)
      expect(lines).toHaveLength(1)
      expect(lines[0]!.guard).toBeTruthy()
      expect(lines[0]!.guard).toBe(runnableSteps[step.id]!.outcomeLabels?.get(outcome))
    }
  }
})

test("only the two agents and the style decision receive model grants", () => {
  const { graph, runnableSteps } = commentAnswering
  expect(graph.steps).toHaveLength(10)
  const writers = ["writer1", "writer2", "writer3", "writer4"]
  for (const id of writers) {
    expect(graph.resources?.[id]).toEqual({ provider: "agentic", type: "generative-inference", permissions: ["generate"] })
  }
  expect(graph.resources?.["styleJudge"]).toEqual({ provider: "classifier", type: "classifier", permissions: ["classify"] })
  for (const step of graph.steps) {
    const agent = step.id === "answer" || step.id === "work"
    const group = agent ? "drafting" : step.id === "checkStyle" ? "checking" : undefined
    const grants = agent ? writers : step.id === "checkStyle" ? ["styleJudge"] : undefined
    expect(step.modelGroup).toBe(group)
    expect(runnableSteps[step.id]!.modelGroup).toBe(group)
    expect(step.access?.resources).toEqual(grants)
    expect(runnableSteps[step.id]!.access.resources).toEqual(grants)
  }
})

const answerJson = (text: string) => JSON.stringify({ kind: "answer", text })

test("each agent uses the first eligible connector, including two connectors offering the same model", () => {
  const { graph } = commentAnswering
  for (const step of graph.steps.filter(step => step.kind === "agent")) {
    const group = graph.modelGroups![step.modelGroup!]!
    const available = new Set(["writer1", "writer2", "writer3", "writer4"])
    const select = () => firstAvailableModel({
      group,
      resolve: ({ resource }) => ({ connector: `Fixture ${resource}`, icon: "", available: available.has(resource) }),
    })
    for (const resource of available) {
      const model = resource === "writer4" ? "gpt-6.2-sol" : "claude-opus-5-5"
      expect(select()).toMatchObject({ resource, model, connector: `Fixture ${resource}` })
      available.delete(resource)
    }
    expect(select()).toBeNull()
  }
})

test("the unbound workflow runs 0.4.0 unchanged with the shared diagram labels", async () => {
  const workflow = withoutStyleJudge(commentAnswering.graph)
  expect(workflow.runnableSteps).toBe(original.runnableSteps)
  expect(workflow.task).toBe(original.task)
  expect(workflow.package).toBe(original.package)
  expect(workflow.package).toMatchObject({ value: { version: "0.4.0" } })
  const { title, steps, events, lines, ...graph } = workflow.graph
  expect(problemsOf(workflow.graph)).toEqual([])
  expect(steps).toHaveLength(9)
  expect(workflow.graph.modelGroups).toBeUndefined()
  expect(workflow.graph.resources).toBeUndefined()
  expect(lines.find(line => "event" in line.from)?.guard).toBe("Comment or reaction received")
  expect({
    ...graph,
    steps: steps.map(({ activity, ...step }) => step),
    events: events.map(event => event.kind === "task" ? { kind: event.kind, id: event.id } : event),
    lines: lines.map(({ guard, ...line }) => line),
  }).toEqual(original.graph)
  expect(title).toBe(commentAnswering.graph.title)
  expect(events).toEqual(commentAnswering.graph.events)
  for (const step of steps) {
    expect(step.activity?.description).toBeTruthy()
    expect(step.activity).toEqual(commentAnswering.graph.steps.find(other => other.id === step.id)?.activity)
  }
  expect(lines.find(({ from }) => "step" in from && from.step === "checkReply" && from.endState === "ok"))
    .toMatchObject({ to: { step: "postReply" }, guard: "Draft verified" })
  const comments = new FakeComments()
  const comment = comments.add({ author: ALEX, text: "What changed?" })
  const jev = new ScriptedJev()
  const agent = new ScriptedAgent(["invalid", answerJson("The limit changed.")])
  const result = await runTask({ workflow, comments, agent, jev, runTwice: "postReply", fields: { source: "workflow-diagram", comment, event: "comment" } })
  expect(result.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "answer", "checkReply", "postReply"])
  expect(result.end).toBe("answered")
  expect(agent.asked[0]?.instructions).toContain("by its id in the graph")
  expect(result.selections).toEqual([])
  expect(comments.writes).toEqual([`react 👀 ${comment}`, "reply c2", `unreact 👀 ${comment}`])
  expect(jev.asked).toEqual([])
})
const planJson = (text: string) => JSON.stringify({ kind: "plan", text })

describe("a person's comment on a workflow element", () => {
  test("a question is seen, answered once with the agent prefix, and its 👀 taken off", async () => {
    const comments = new FakeComments()
    const asked = comments.add({ author: ALEX, text: "Why does Judge run twice?" })
    const agent = new ScriptedAgent([answerJson("Judge runs once per draft round.")])
    const done = await runTask({ comments, agent, fields: { source: "workflow-diagram", comment: asked, event: "comment" } })
    expect(done.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "checkStyle", "postReply"])
    expect(done.end).toBe("answered")
    expect(done.selections).toEqual([
      { step: "answer", resource: "writer1", model: "claude-opus-5-5", connector: "Fixture writer1" },
      { step: "checkStyle", resource: "styleJudge", model: "jev-latest", connector: "Fixture styleJudge" },
    ])
    expect(comments.writes).toEqual([`react 👀 ${asked}`, "reply c2", `unreact 👀 ${asked}`])
    expect(comments.find("c2").text).toBe("🤖: Judge runs once per draft round.")
    expect(comments.find(asked).reactions).toEqual([])
    expect(done.fields.posted).toBe("c2")
    // The agent read the comment's place, its conversation and the graph of its version.
    expect(agent.asked[0]!.prompt).toContain("step:judge of the workflow skillRefinement")
    expect(agent.asked[0]!.prompt).toContain("[c1] person alex: Why does Judge run twice?")
    expect(agent.asked[0]!.cached).toContain('"name":"skillRefinement"')
  })

  test("a request for a change gets a plan, which says it is one", async () => {
    const comments = new FakeComments()
    const asked = comments.add({ author: ALEX, text: "Cap Judge at two rounds." })
    const done = await runTask({ comments, agent: new ScriptedAgent([planJson("1. Set Judge's round cap to 2.")]), fields: { source: "workflow-diagram", comment: asked, event: "comment" } })
    expect(done.end).toBe("planned")
    expect(comments.find("c2").text).toBe("🤖: **Plan**\n\n1. Set Judge's round cap to 2.")
  })

  test("a reply posted before a lost report is not posted again when the step runs again", async () => {
    const comments = new FakeComments()
    const asked = comments.add({ author: ALEX, text: "What does Check reply check?" })
    const done = await runTask({ comments, agent: new ScriptedAgent([answerJson("Its length and form.")]), fields: { source: "workflow-diagram", comment: asked, event: "comment" }, runTwice: "postReply" })
    expect(done.end).toBe("answered")
    expect(comments.writes.filter((write) => write.startsWith("reply"))).toEqual(["reply c2"])
    expect(comments.comments.filter((comment) => comment.author.kind === "agent")).toHaveLength(1)
  })
})

describe("what is not for the agent", () => {
  test("an agent's own post ends the task with nothing written", async () => {
    const comments = new FakeComments()
    const root = comments.add({ author: ALEX, text: "Why?" })
    const own = comments.add({ author: { kind: "agent", agent: "clanker", workflow: "commentAnswering", run: "r" }, text: "🤖: Because.", conversation: root })
    const agent = new ScriptedAgent([answerJson("unused")])
    const done = await runTask({ comments, agent, fields: { source: "workflow-diagram", comment: own, event: "comment" } })
    expect(done.end).toBe("ignored")
    expect(comments.writes).toEqual([])
    expect(agent.asked).toHaveLength(0)
  })

  test("a person's post starting with 🤖 is an agent's, whoever wrote it", async () => {
    const comments = new FakeComments()
    const posted = comments.add({ author: ALEX, text: "🤖: pasted from another agent" })
    expect((await runTask({ comments, agent: new ScriptedAgent([]), fields: { source: "workflow-diagram", comment: posted, event: "comment" } })).end).toBe("ignored")
  })

  test("a reaction other than a person's 👍 on a plan approves nothing", async () => {
    const comments = new FakeComments()
    const root = comments.add({ author: ALEX, text: "Why?" })
    comments.personReacts({ comment: root, emoji: "👍" })
    expect((await runTask({ comments, agent: new ScriptedAgent([]), fields: { source: "workflow-diagram", comment: root, event: "reaction" } })).end).toBe("ignored")
  })
})

describe("an approved plan", () => {
  const CLANKER = { kind: "agent", agent: "clanker", workflow: "commentAnswering", run: "r" } as const
  const withPlan = () => {
    const comments = new FakeComments()
    const root = comments.add({ author: ALEX, text: "Cap Judge at two rounds." })
    const plan = comments.add({ author: CLANKER, text: "🤖: **Plan**\n\n1. Cap it.", conversation: root })
    return { comments, root, plan }
  }
  const reportJson = (summary: string, link: string) => JSON.stringify({ summary, link })
  const DONE = reportJson("Capped Judge at two rounds.", "https://github.com/jive-sh/x/pull/3")

  test('a person\'s "yes" is acknowledged once, the plan carried out, and the acknowledgement edited into "Done in"', async () => {
    const { comments, root } = withPlan()
    const yes = comments.add({ author: ALEX, text: "@clanker Yes.", conversation: root })
    const agent = new ScriptedAgent([DONE])
    const done = await runTask({ comments, agent, unavailable: ["writer1", "writer2", "writer3"], fields: { source: "workflow-diagram", comment: yes, event: "comment" } })
    expect(done.trace).toEqual(["decide", "acknowledge", "work", "checkWork", "reportOutcome"])
    expect(done.selections).toEqual([{ step: "work", resource: "writer4", model: "gpt-6.2-sol", connector: "Fixture writer4" }])
    expect(done.end).toBe("done")
    expect(done.fields).toMatchObject({ plan: "c2", acknowledgement: "c4", workResult: "done" })
    expect(comments.writes).toEqual(["reply c4", "edit c4"])
    expect(comments.find("c4").text).toBe("🤖: Done in https://github.com/jive-sh/x/pull/3\n\nCapped Judge at two rounds.")
    // The agent works in its working folder, told to carry out exactly the plan it is pointed to.
    expect(agent.asked[0]!.tools).toEqual({ kind: "working", folder: ".", maxTurns: 50, mayWrite: ["**"] })
    expect(agent.asked[0]!.prompt).toContain("The approved plan is [c2]. Carry it out.")
  })

  test("a person's 👍 on the plan approves it too", async () => {
    const { comments, plan } = withPlan()
    comments.personReacts({ comment: plan, emoji: "👍🏽" })
    const done = await runTask({ comments, agent: new ScriptedAgent([DONE]), fields: { source: "workflow-diagram", comment: plan, event: "reaction" } })
    expect(done.end).toBe("done")
  })

  test("a second approval of a plan already taken up is not for the agent", async () => {
    const { comments, root, plan } = withPlan()
    const yes = comments.add({ author: ALEX, text: "yes", conversation: root })
    await runTask({ comments, agent: new ScriptedAgent([DONE]), fields: { source: "workflow-diagram", comment: yes, event: "comment" } })
    comments.personReacts({ comment: plan, emoji: "👍" })
    const agent = new ScriptedAgent([DONE])
    const again = await runTask({ comments, agent, fields: { source: "workflow-diagram", comment: plan, event: "reaction" } })
    expect(again.end).toBe("ignored")
    expect(agent.asked).toHaveLength(0)
    expect(comments.writes.filter((write) => write.startsWith("reply"))).toHaveLength(1)
  })

  test("an approval that meets another task's acknowledgement in Acknowledge ends there, posting nothing more", async () => {
    const { comments, root, plan } = withPlan()
    const yes = comments.add({ author: ALEX, text: "yes", conversation: root })
    let other = ""
    const agent = new ScriptedAgent([DONE])
    const done = await runTask({
      comments,
      agent,
      fields: { source: "workflow-diagram", comment: yes, event: "comment" },
      // Another approval's task acknowledges the plan after this one's Decide.
      beforeStep: (step) => {
        if (step === "acknowledge") other = Effect.runSync(Effect.gen(() => comments.reply({ conversation: root, agent: "clanker", text: "🤖: Plan is approved, working on it...", key: `ack:${plan}` }))).comment
      },
      get otherTasks() {
        return [{ taskId: "task-other", workflow: "commentAnswering", fields: { plan, acknowledgement: other }, files: [], notes: [], at: { step: "work" } }]
      },
    })
    expect(done.end).toBe("alreadyApproved")
    expect(agent.asked).toHaveLength(0)
    expect(comments.writes).toEqual([`reply ${other}`])
  })

  test("an acknowledgement posted by a run whose report was lost is this task's own, and the work goes on", async () => {
    const { comments, root } = withPlan()
    const yes = comments.add({ author: ALEX, text: "yes", conversation: root })
    const done = await runTask({ comments, agent: new ScriptedAgent([DONE]), fields: { source: "workflow-diagram", comment: yes, event: "comment" }, runTwice: "acknowledge" })
    expect(done.end).toBe("done")
    expect(comments.writes).toEqual(["reply c4", "edit c4"])
  })

  test("a report that fails Check work three times stops the work, and the acknowledgement says why", async () => {
    const { comments, root } = withPlan()
    const yes = comments.add({ author: ALEX, text: "yes", conversation: root })
    const agent = new ScriptedAgent([reportJson("Did it.", "not a link")])
    const done = await runTask({ comments, agent, fields: { source: "workflow-diagram", comment: yes, event: "comment" } })
    expect(done.trace).toEqual(["decide", "acknowledge", "work", "checkWork", "work", "checkWork", "work", "checkWork", "reportOutcome"])
    expect(done.end).toBe("workStopped")
    expect(agent.asked[1]!.prompt).toContain("Your earlier reports were sent back:\n- the link is not one https address")
    expect(comments.find("c4").text).toBe("🤖: I couldn't carry out the plan: the link is not one https address where a person sees the work")
  })

  test('a "yes" with no plan before it is a comment for the agent', async () => {
    const comments = new FakeComments()
    const yes = comments.add({ author: ALEX, text: "yes" })
    expect((await runTask({ comments, agent: new ScriptedAgent([answerJson("Yes to what?")]), fields: { source: "workflow-diagram", comment: yes, event: "comment" } })).end).toBe("answered")
  })
})

describe("Check reply, the verifier", () => {
  test("a draft sent back goes to Answer again with why, and a good second draft is posted", async () => {
    const comments = new FakeComments()
    const asked = comments.add({ author: ALEX, text: "Why?" })
    const agent = new ScriptedAgent(["no json here", answerJson("Because of the cap.")])
    const done = await runTask({ comments, agent, fields: { source: "workflow-diagram", comment: asked, event: "comment" } })
    expect(done.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "answer", "checkReply", "checkStyle", "postReply"])
    expect(done.end).toBe("answered")
    expect(agent.asked[1]!.prompt).toContain("Your earlier drafts were sent back:\n- the reply was not one JSON object")
  })

  test("after three bad drafts the comment is left unanswered, with its 👀 still on to say so", async () => {
    const comments = new FakeComments()
    const asked = comments.add({ author: ALEX, text: "Why?" })
    const agent = new ScriptedAgent([answerJson("ask @clanker again")])
    const done = await runTask({ comments, agent, fields: { source: "workflow-diagram", comment: asked, event: "comment" } })
    expect(done.end).toBe("unanswered")
    expect(agent.asked).toHaveLength(3)
    expect(comments.writes).toEqual([`react 👀 ${asked}`])
    expect(done.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "answer", "checkReply", "answer", "checkReply"])
    expect(done.notes.at(-1)!.note).toBe("ended givenUp: line step.checkReply.again>step.answer reached its limit")
  })
})

describe("Check style, the style guide", () => {
  const ESSAY = "- Judge runs once per round. It reads the draft. Then it scores it."
  const SHORT = "- Judge runs once per round, [as its step says](https://jive.sh/judge)."

  test("a missing classifier selection never calls a default resource", async () => {
    const comments = new FakeComments()
    const comment = comments.add({ author: ALEX, text: "Why?" })
    const jev = new ScriptedJev()
    const { runnableSteps } = commentAnswering
    const workflow = {
      ...commentAnswering,
      runnableSteps: { ...runnableSteps, checkStyle: { ...runnableSteps["checkStyle"]!, modelGroup: undefined } },
    }
    await expect(runTask({
      workflow, comments, jev, agent: new ScriptedAgent([answerJson(SHORT)]),
      fields: { source: "workflow-diagram", comment, event: "comment" },
    })).rejects.toBe("Check style requires a selected classifier")
    expect(jev.asked).toEqual([])
    expect(comments.writes).toEqual([`react 👀 ${comment}`])
  })

  test("a draft that misses the guide goes back to Answer with a reason per failure, and the draft that meets it is posted", async () => {
    const comments = new FakeComments()
    const asked = comments.add({ author: ALEX, text: "Why does Judge run twice?" })
    const agent = new ScriptedAgent([answerJson(ESSAY), answerJson(SHORT)])
    const jev = new ScriptedJev([{ bullet1_need: "mechanics" }, {}])
    const done = await runTask({ comments, agent, jev, fields: { source: "workflow-diagram", comment: asked, event: "comment" } })
    expect(done.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "checkStyle", "answer", "checkReply", "checkStyle", "postReply"])
    expect(done.end).toBe("answered")
    expect(agent.asked[1]!.prompt).toContain(
      'Your earlier drafts were sent back:\n- a bullet holds at most 2 sentences; this one holds 3: "Judge runs once per round. It reads the draft. Then it scores it."; ' +
        'Bullet 1 ("Judge runs once per round. It reads the draft. Then it score…"): explains mechanics they don\'t need to approve: keep only the change',
    )
    expect(comments.find("c2").text).toBe(`🤖: ${SHORT}`)
    // Jev was asked about the draft's text, every question of the reply in one request.
    expect(jev.asked[1]!.state).toEqual({ reply: SHORT })
    expect(Object.keys(jev.asked[1]!.questions)).toEqual(["bullet1_need", "bullet1_plain", "bullet1_links", "reply_short"])
  })

  test("after three drafts that miss the guide nothing is posted, and the notes say why", async () => {
    const comments = new FakeComments()
    const asked = comments.add({ author: ALEX, text: "Why?" })
    const agent = new ScriptedAgent([answerJson(SHORT)])
    const done = await runTask({ comments, agent, jev: new ScriptedJev([{ reply_short: "longer" }]), fields: { source: "workflow-diagram", comment: asked, event: "comment" } })
    expect(done.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "checkStyle", "answer", "checkReply", "checkStyle", "answer", "checkReply", "checkStyle"])
    expect(done.end).toBe("unanswered")
    expect(comments.writes).toEqual([`react 👀 ${asked}`])
    expect(done.notes.slice(-2).map((note) => note.note)).toEqual([
      "The reply as a whole could say the same in fewer words: merge or cut parts",
      "ended givenUp: line step.checkStyle.again>step.answer reached its limit",
    ])
  })
})
