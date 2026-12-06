/** One comment through the whole workflow, on fakes of the services its steps declare. */
import { describe, expect, test } from "bun:test"
import { FakeComments, runTask, ScriptedAgent } from "./testing/harness"

const ALEX = { kind: "person", account: "alex" } as const
const answerJson = (text: string) => JSON.stringify({ kind: "answer", text })
const planJson = (text: string) => JSON.stringify({ kind: "plan", text })

describe("a person's comment on a workflow element", () => {
  test("a question is seen, answered once with the agent prefix, and its 👀 taken off", async () => {
    const comments = new FakeComments()
    const asked = comments.add({ author: ALEX, text: "Why does Judge run twice?" })
    const agent = new ScriptedAgent([answerJson("Judge runs once per draft round.")])
    const done = await runTask({ comments, agent, fields: { source: "workflow-diagram", comment: asked, event: "comment" } })
    expect(done.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "postReply"])
    expect(done.end).toBe("answered")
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

describe("approving a plan", () => {
  const withPlan = () => {
    const comments = new FakeComments()
    const root = comments.add({ author: ALEX, text: "Cap Judge at two rounds." })
    const plan = comments.add({ author: { kind: "agent", agent: "clanker", workflow: "commentAnswering", run: "r" }, text: "🤖: **Plan**\n\n1. Cap it.", conversation: root })
    return { comments, root, plan }
  }

  test('a person\'s "yes" after a plan approves it', async () => {
    const { comments, root } = withPlan()
    const yes = comments.add({ author: ALEX, text: "@clanker Yes.", conversation: root })
    const done = await runTask({ comments, agent: new ScriptedAgent([]), fields: { source: "workflow-diagram", comment: yes, event: "comment" } })
    expect(done.end).toBe("approvalReceived")
    expect(done.notes.at(-1)!.note).toBe("approves the plan c2")
  })

  test("a person's 👍 on the plan approves it", async () => {
    const { comments, plan } = withPlan()
    comments.personReacts({ comment: plan, emoji: "👍" })
    expect((await runTask({ comments, agent: new ScriptedAgent([]), fields: { source: "workflow-diagram", comment: plan, event: "reaction" } })).end).toBe("approvalReceived")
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
    expect(done.trace).toEqual(["decide", "markSeen", "answer", "checkReply", "answer", "checkReply", "postReply"])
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
