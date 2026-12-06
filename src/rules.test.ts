import { describe, expect, test } from "bun:test"
import { draftProblems, replyText, saysYes, tagsAgent } from "./rules"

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
