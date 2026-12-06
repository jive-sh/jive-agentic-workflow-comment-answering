import { describe, expect, test } from "bun:test"
import { alreadyTakenUp, draftProblems, outcomeText, replyText, saysYes, tagsAgent, workReportProblems } from "./rules"

describe("tagsAgent", () => {
  test.each([
    { name: "a tag in words", text: "hey @clanker why?", tags: true },
    { name: "a tag in other capitals", text: "@Clanker look", tags: true },
    { name: "a tag ending a sentence", text: "ask @clanker.", tags: true },
    { name: "a longer name", text: "@clankers look", tags: false },
    { name: "an email address", text: "mail x@clanker.io", tags: false },
    { name: "a domain after the tag", text: "@clanker.io", tags: false },
    { name: "a quoted line", text: "> @clanker said\nok", tags: false },
    { name: "inline code", text: "run `@clanker`", tags: false },
    { name: "a code block", text: "```\n@clanker\n```", tags: false },
  ])("$name", ({ text, tags }) => {
    expect(tagsAgent(text)).toBe(tags)
  })
})

describe("saysYes", () => {
  test.each([
    { name: "yes", text: "yes", yes: true },
    { name: "Yes with a full stop", text: "Yes.", yes: true },
    { name: "the tag then yes", text: "@clanker yes", yes: true },
    { name: "yes and more words", text: "yes but change step 2", yes: false },
    { name: "no", text: "no", yes: false },
  ])("$name", ({ text, yes }) => {
    expect(saysYes(text)).toBe(yes)
  })
})

describe("drafts", () => {
  test("a plan is posted under its heading, an answer under the prefix alone", () => {
    expect(replyText({ kind: "plan", text: " 1. Do it. " })).toBe("🤖: **Plan**\n\n1. Do it.")
    expect(replyText({ kind: "answer", text: "Because." })).toBe("🤖: Because.")
  })

  test.each([
    { name: "an empty text", text: "  ", problem: "the text is empty" },
    { name: "a text over the limit", text: "x".repeat(7_981), problem: "the text has 7981 characters, more than the 7980 a reply holds" },
    { name: "the prefix written by the agent", text: "🤖: hi", problem: "the text starts with 🤖, which the workflow adds itself" },
    { name: "the plan heading written by the agent", text: "**Plan** 1.", problem: "the text starts with **Plan**, which the workflow adds to a plan itself" },
  ])("$name is sent back", ({ text, problem }) => {
    expect(draftProblems({ kind: "answer", text })).toEqual([problem])
  })
})

describe("approved work", () => {
  const agentPost = (id: string, text: string) => ({ id, author: { kind: "agent" as const, agent: "clanker", workflow: "commentAnswering", run: "r" }, text, createdAt: 1, reactions: [] })
  const person = (id: string, text: string) => ({ id, author: { kind: "person" as const, account: "alex" }, text, createdAt: 1, reactions: [] })

  test.each([
    { name: "no acknowledgement after the plan", after: [person("c3", "yes")], takenUp: false },
    { name: "the acknowledgement as posted", after: [agentPost("c3", "🤖: Plan is approved, working on it...")], takenUp: true },
    { name: "the acknowledgement edited into Done in", after: [agentPost("c3", "🤖: Done in https://x\n\nDid it.")], takenUp: true },
    { name: "the acknowledgement edited into why it stopped", after: [agentPost("c3", "🤖: I couldn't carry out the plan: no link")], takenUp: true },
    { name: "a person quoting the acknowledgement", after: [person("c3", "🤖: Plan is approved, working on it...")], takenUp: false },
  ])("a plan with $name is taken up: $takenUp", ({ after, takenUp }) => {
    expect(alreadyTakenUp({ plan: "c2", comments: [person("c1", "do it"), agentPost("c2", "🤖: **Plan**\n\n1."), ...after] })).toBe(takenUp)
  })

  test.each([
    { name: "a link that isn't https", report: { summary: "Did it.", link: "http://x" }, problem: "the link is not one https address where a person sees the work" },
    { name: "two links", report: { summary: "Did it.", link: "https://a https://b" }, problem: "the link is not one https address where a person sees the work" },
    { name: "an empty summary", report: { summary: " ", link: "https://x" }, problem: "the summary is empty" },
    { name: "a tag in the summary", report: { summary: "ask @clanker", link: "https://x" }, problem: "the summary tags @clanker, which would hand the report back to the agent" },
  ])("$name is sent back", ({ report, problem }) => {
    expect(workReportProblems(report)).toEqual([problem])
  })

  test("the acknowledgement ends as Done in and its link, or as why the plan stopped", () => {
    expect(outcomeText({ kind: "done", report: { summary: " Did it. ", link: " https://x " } })).toBe("🤖: Done in https://x\n\nDid it.")
    expect(outcomeText({ kind: "failed", why: "no link" })).toBe("🤖: I couldn't carry out the plan: no link")
  })
})
