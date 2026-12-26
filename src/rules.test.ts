import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import {
  alreadyTakenUp,
  bulletProblems,
  bulletsOf,
  decide,
  draftProblems,
  outcomeText,
  partsOf,
  replyText,
  saysYes,
  sentencesIn,
  STYLE_GUIDE,
  tagsAgent,
  workReportProblems,
} from "./rules";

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
    expect(tagsAgent(text)).toBe(tags);
  });
});

describe("saysYes", () => {
  test.each([
    { name: "yes", text: "yes", yes: true },
    { name: "Yes with a full stop", text: "Yes.", yes: true },
    { name: "the tag then yes", text: "@clanker yes", yes: true },
    { name: "yes and more words", text: "yes but change step 2", yes: false },
    { name: "no", text: "no", yes: false },
  ])("$name", ({ text, yes }) => {
    expect(saysYes(text)).toBe(yes);
  });
});

describe("drafts", () => {
  test("a plan is posted under its heading, an answer under the prefix alone", () => {
    expect(replyText({ kind: "plan", text: " 1. Do it. " })).toBe("🤖: **Plan**\n\n1. Do it.");
    expect(replyText({ kind: "answer", text: "Because." })).toBe("🤖: Because.");
  });

  test.each([
    { name: "an empty text", text: "  ", problem: "the text is empty" },
    { name: "a text over the limit", text: "x".repeat(7_981), problem: "the text has 7981 characters, more than the 7980 a reply holds" },
    { name: "the prefix written by the agent", text: "🤖: hi", problem: "the text starts with 🤖, which the workflow adds itself" },
    { name: "the plan heading written by the agent", text: "**Plan** 1.", problem: "the text starts with **Plan**, which the workflow adds to a plan itself" },
  ])("$name is sent back", ({ text, problem }) => {
    expect(draftProblems({ kind: "answer", text })).toEqual([problem]);
  });
});

describe("approved work", () => {
  const agentPost = (id: string, text: string) => ({
    id,
    author: { kind: "agent" as const, agent: "clanker", workflow: "commentAnswering", run: "r" },
    text,
    createdAt: 1,
    reactions: [],
    maybeEditedAt: Option.none(),
  });
  const person = (id: string, text: string) => ({
    id,
    author: { kind: "person" as const, account: "member" },
    text,
    createdAt: 1,
    reactions: [],
    maybeEditedAt: Option.none(),
  });

  test.each([
    { name: "no acknowledgement after the plan", after: [person("c3", "yes")], takenUp: false },
    { name: "the acknowledgement as posted", after: [agentPost("c3", "🤖: Plan is approved, working on it...")], takenUp: true },
    { name: "the acknowledgement edited into Done in", after: [agentPost("c3", "🤖: Done in https://x\n\nDid it.")], takenUp: true },
    { name: "the acknowledgement edited into why it stopped", after: [agentPost("c3", "🤖: I couldn't carry out the plan: no link")], takenUp: true },
    { name: "a person quoting the acknowledgement", after: [person("c3", "🤖: Plan is approved, working on it...")], takenUp: false },
  ])("a plan with $name is taken up: $takenUp", ({ after, takenUp }) => {
    expect(alreadyTakenUp({ plan: "c2", comments: [person("c1", "do it"), agentPost("c2", "🤖: **Plan**\n\n1."), ...after] })).toBe(takenUp);
  });

  test("a plan or an approval that is not in the conversation it was read with counts for nothing", () => {
    const comments = [person("c1", "do it"), agentPost("c2", "🤖: **Plan**\n\n1."), agentPost("c3", "🤖: Plan is approved, working on it...")];
    expect(alreadyTakenUp({ plan: "c9", comments })).toBe(false);
    expect(decide({ event: "comment", comment: person("c9", "yes"), comments: comments.slice(0, 2) })).toEqual({ kind: "forAgent" });
  });

  test.each([
    {
      name: "a link that isn't https",
      report: { summary: "Did it.", link: "http://x" },
      problem: "the link is not one https address where a person sees the work",
    },
    {
      name: "two links",
      report: { summary: "Did it.", link: "https://a https://b" },
      problem: "the link is not one https address where a person sees the work",
    },
    { name: "an empty summary", report: { summary: " ", link: "https://x" }, problem: "the summary is empty" },
    {
      name: "a tag in the summary",
      report: { summary: "ask @clanker", link: "https://x" },
      problem: "the summary tags @clanker, which would hand the report back to the agent",
    },
  ])("$name is sent back", ({ report, problem }) => {
    expect(workReportProblems(report)).toEqual([problem]);
  });

  test("the acknowledgement ends as Done in and its link, or as why the plan stopped", () => {
    expect(outcomeText({ kind: "done", report: { summary: " Did it. ", link: " https://x " } })).toBe("🤖: Done in https://x\n\nDid it.");
    expect(outcomeText({ kind: "failed", why: "no link" })).toBe("🤖: I couldn't carry out the plan: no link");
  });
});

describe("sentencesIn", () => {
  test.each([
    { name: "one sentence", bullet: "Judge runs once.", sentences: 1 },
    { name: "no end mark, which is still one", bullet: "Judge runs once", sentences: 1 },
    { name: "three full stops", bullet: "One. Two. Three.", sentences: 3 },
    { name: "a question and an exclamation", bullet: "Is it? Yes! Done.", sentences: 3 },
    { name: "an ellipsis, counted once", bullet: "Wait... really.", sentences: 2 },
    { name: "a number with a dot", bullet: "Version 1.2 is out.", sentences: 1 },
    { name: "a link whose address has dots", bullet: "Read [the guide](https://x.com/v1.2/a.md). Then reply.", sentences: 2 },
    { name: "a link's text with a full stop inside", bullet: "See [the doc. tab](https://x.com) now.", sentences: 2 },
    { name: "inline code with dots and spaces", bullet: "Run `bun test a.test.ts. now` first.", sentences: 1 },
    { name: "a bare address with dots", bullet: "Open https://github.com/jive-sh/x/blob/a.b/c.ts and look.", sentences: 1 },
    { name: "a bare address with a dot inside, mid-sentence", bullet: "Point https://example.com/x.y at it.", sentences: 1 },
  ])("$name: $sentences", ({ bullet, sentences }) => {
    expect(sentencesIn(bullet)).toBe(sentences);
  });
});

describe("the parts of a reply", () => {
  test.each([
    { name: "dashes", text: "- a\n- b", bullets: ["a", "b"] },
    { name: "stars and pluses", text: "* a\n+ b", bullets: ["a", "b"] },
    { name: "numbers with a dot or a bracket", text: "1. one\n2) two", bullets: ["one", "two"] },
    { name: "continuation lines, up to a blank line", text: "- x\n  continued line\n\nprose", bullets: ["x continued line"] },
    { name: "a dash with no space after it", text: "-no space", bullets: [] },
    { name: "prose only", text: "Just prose. More prose.", bullets: [] },
  ])("bullets of $name", ({ text, bullets }) => {
    expect(bulletsOf(text)).toEqual(bullets);
  });

  test("each bullet and each paragraph outside bullets is a part, numbered within its kind; the plan heading is none", () => {
    expect(partsOf("**Plan**\n\nIntro line\nstill intro\n\n- a\n  more of a\n- b\n\nOutro.")).toEqual([
      { kind: "Paragraph", number: 1, text: "Intro line still intro" },
      { kind: "Bullet", number: 1, text: "a more of a" },
      { kind: "Bullet", number: 2, text: "b" },
      { kind: "Paragraph", number: 2, text: "Outro." },
    ]);
  });
});

describe("bulletProblems", () => {
  test.each([
    { name: "bullets of two sentences or fewer", text: "- One. Two.\n- Three.", problems: [] },
    { name: "a paragraph of many sentences outside bullets", text: "One. Two. Three. Four.\n\n- Fine.", problems: [] },
    {
      name: "a bullet of three sentences",
      text: "- One. Two. Three.\n- Fine.",
      problems: ['a bullet holds at most 2 sentences; this one holds 3: "One. Two. Three."'],
    },
    {
      name: "sentences on a continuation line",
      text: "- One.\n  Two. Three.",
      problems: ['a bullet holds at most 2 sentences; this one holds 3: "One. Two. Three."'],
    },
    {
      name: "a sentence ending in a bare address",
      text: "- See https://example.com/a. Then this. And that.",
      problems: ['a bullet holds at most 2 sentences; this one holds 3: "See https://example.com/a. Then this. And that."'],
    },
    {
      name: "a sentence ending in an address in angle brackets",
      text: "- Open <https://example.com/a>. Then this. And that.",
      problems: ['a bullet holds at most 2 sentences; this one holds 3: "Open <https://example.com/a>. Then this. And that."'],
    },
    {
      name: "each long bullet, cut at 80 characters",
      text: `- ${"word ".repeat(20)}one. Two. Three.\n- A. B. C. D.`,
      problems: [
        `a bullet holds at most 2 sentences; this one holds 3: "${"word ".repeat(16)}…"`,
        'a bullet holds at most 2 sentences; this one holds 4: "A. B. C. D."',
      ],
    },
  ])("$name", ({ text, problems }) => {
    expect(bulletProblems(text)).toEqual(problems);
  });

  test("the style guide holds its text, with the bullet limit", () => {
    expect(STYLE_GUIDE)
      .toBe(`- As short as possible while complete: only what the person needs to understand or approve; never what stays unchanged, mechanics, or restated context.
- Plain English a reader understands cold: complete sentences, no jargon or internal ids without a link.
- Each bullet at most 2 sentences.
- Links what it names (a heading, a doc tab, a file, a commit, a PR) instead of describing where it is.`);
  });
});
