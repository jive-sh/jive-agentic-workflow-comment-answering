import { describe, expect, test } from "bun:test";
import type { TaskNote, WorkflowComments } from "@jive-sh/workflow-platform";
import { Array, Option } from "effect";
import {
  bulletProblems,
  bulletsOf,
  type Decision,
  decide,
  draftProblems,
  MOST_ERROR_CHARACTERS,
  outcomeText,
  partsOf,
  readableError,
  replyText,
  saysYes,
  sentencesIn,
  STYLE_GUIDE,
  tagsAgent,
  whyWorkStopped,
  workReportProblems,
} from "./rules";

/** A diagram comment, as the diagram comments' source gives it. */
type Comment = WorkflowComments.WorkflowComment & { readonly edited: boolean };

/** The rules of a diagram or a document, where every comment counts, and of a pull request, where only a tagged one does. */
const EVERY_COMMENT = { needsTag: false, approvesByYes: true, approvesByThumbsUp: true };
const TAGGED_ONLY = { needsTag: true, approvesByYes: false, approvesByThumbsUp: true };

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
    { name: "the tag in other capitals, then YES and marks", text: " @Clanker  YES!. ", yes: true },
    { name: "yes and more words", text: "yes but change step 2", yes: false },
    { name: "no", text: "no", yes: false },
    { name: "not approved", text: "not approved", yes: false },
    { name: "no, then yes", text: "no yes", yes: false },
    { name: "a longer name that holds the tag, run into yes", text: "@clankeryes", yes: false },
    { name: "a longer name that holds the tag", text: "@clankerbot yes", yes: false },
    { name: "the tag inside another word", text: "y@clankeres", yes: false },
    { name: "a name that ends with the tag", text: "@not-clanker yes", yes: false },
    { name: "the tag after yes", text: "yes @clanker", yes: false },
    { name: "the tag twice", text: "@clanker @clanker yes", yes: false },
    { name: "a quoted yes", text: "> yes", yes: false },
    { name: "a quoted plan, then yes", text: "> 🤖: **Plan**\n> 1. Cap it.\n\nyes", yes: false },
    { name: "yes in inline code", text: "`yes`", yes: false },
    { name: "yes in a code block", text: "```\nyes\n```", yes: false },
    { name: "yes, quoted", text: '"yes"', yes: false },
    { name: "a question", text: "yes?", yes: false },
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
    edited: false,
  });
  const person = (id: string, text: string) => ({
    id,
    author: { kind: "person" as const, account: "member" },
    text,
    createdAt: 1,
    reactions: [],
    maybeEditedAt: Option.none(),
    edited: false,
  });

  const PLAN = "🤖: **Plan**\n\n1. Cap it.";
  const NEWER_PLAN = "🤖: **Plan**\n\n1. Cap it at three.";
  const ACK = "🤖: Plan is approved, working on it...";
  const MEMBER = { kind: "person", account: "member" } as const;
  const withReactions = (comment: Comment, reactions: Comment["reactions"]): Comment => ({ ...comment, reactions });
  const thumbsUp = (by: WorkflowComments.CommentReaction["by"], emoji = "👍") => [{ emoji, by }];

  /** A conversation, oldest first; the comment new or reacted to, by its id; and what Decide says of it. */
  interface Case {
    readonly name: string;
    readonly event: "comment" | "reaction";
    readonly comments: ReadonlyArray<Comment>;
    readonly comment: string;
    readonly decision: Decision;
  }

  /** The approval rule against its near misses. */
  test.each<Case>([
    {
      name: "a person's yes right after the plan approves it",
      event: "comment",
      comments: [person("c1", "do it"), agentPost("c2", PLAN), person("c3", "yes")],
      comment: "c3",
      decision: { kind: "approves", plan: "c2", approvers: ["member"] },
    },
    {
      name: "a person's yes after the tag approves it",
      event: "comment",
      comments: [person("c1", "do it"), agentPost("c2", PLAN), person("c3", "@clanker Yes!")],
      comment: "c3",
      decision: { kind: "approves", plan: "c2", approvers: ["member"] },
    },
    {
      name: "a longer account name that holds the agent's approves nothing",
      event: "comment",
      comments: [person("c1", "do it"), agentPost("c2", PLAN), person("c3", "@clankeryes")],
      comment: "c3",
      decision: { kind: "forAgent", asker: "member" },
    },
    {
      name: "a quoted yes approves nothing",
      event: "comment",
      comments: [person("c1", "do it"), agentPost("c2", PLAN), person("c3", "> yes")],
      comment: "c3",
      decision: { kind: "forAgent", asker: "member" },
    },
    {
      name: "a yes in a code block approves nothing",
      event: "comment",
      comments: [person("c1", "do it"), agentPost("c2", PLAN), person("c3", "```\nyes\n```")],
      comment: "c3",
      decision: { kind: "forAgent", asker: "member" },
    },
    {
      name: '"not approved" approves nothing',
      event: "comment",
      comments: [person("c1", "do it"), agentPost("c2", PLAN), person("c3", "not approved")],
      comment: "c3",
      decision: { kind: "forAgent", asker: "member" },
    },
    {
      name: "a yes to an older plan, read after a newer one was posted, approves nothing",
      event: "comment",
      comments: [person("c1", "do it"), agentPost("c2", PLAN), person("c3", "yes"), agentPost("c4", NEWER_PLAN)],
      comment: "c3",
      decision: { kind: "forAgent", asker: "member" },
    },
    {
      name: "a yes after the acknowledgement follows it, not the plan, and approves nothing",
      event: "comment",
      comments: [person("c1", "do it"), agentPost("c2", PLAN), person("c3", "yes"), agentPost("c4", ACK), person("c5", "yes")],
      comment: "c5",
      decision: { kind: "forAgent", asker: "member" },
    },
    {
      name: "a yes after a person's look-alike of a plan approves nothing",
      event: "comment",
      comments: [person("c1", "do it"), agentPost("c2", PLAN), person("c3", PLAN), person("c4", "yes")],
      comment: "c4",
      decision: { kind: "forAgent", asker: "member" },
    },
    {
      name: "an agent's yes approves nothing",
      event: "comment",
      comments: [person("c1", "do it"), agentPost("c2", PLAN), agentPost("c3", "yes")],
      comment: "c3",
      decision: { kind: "notForAgent", why: "it is an agent's post" },
    },
    {
      name: "a person's 👍 in any skin tone on the plan approves it",
      event: "reaction",
      comments: [person("c1", "do it"), withReactions(agentPost("c2", PLAN), thumbsUp(MEMBER, "👍🏿"))],
      comment: "c2",
      decision: { kind: "approves", plan: "c2", approvers: ["member"] },
    },
    {
      name: "a person's 👍 on a plan already taken up approves it again, which Acknowledge ends alreadyApproved",
      event: "reaction",
      comments: [person("c1", "do it"), withReactions(agentPost("c2", PLAN), thumbsUp(MEMBER)), agentPost("c3", ACK)],
      comment: "c2",
      decision: { kind: "approves", plan: "c2", approvers: ["member"] },
    },
    {
      name: "a person's 👍 on an older plan approves nothing",
      event: "reaction",
      comments: [person("c1", "do it"), withReactions(agentPost("c2", PLAN), thumbsUp(MEMBER)), agentPost("c3", NEWER_PLAN)],
      comment: "c2",
      decision: { kind: "notForAgent", why: "the plan c2 is not the newest plan of its conversation" },
    },
    {
      name: "a person's 👍 on the acknowledgement approves nothing",
      event: "reaction",
      comments: [person("c1", "do it"), agentPost("c2", PLAN), withReactions(agentPost("c3", ACK), thumbsUp(MEMBER))],
      comment: "c3",
      decision: { kind: "notForAgent", why: "the reaction is no person's 👍 on a plan" },
    },
    {
      name: "a person's 👍 on another comment of the conversation approves nothing",
      event: "reaction",
      comments: [withReactions(person("c1", "do it"), thumbsUp(MEMBER)), agentPost("c2", PLAN)],
      comment: "c1",
      decision: { kind: "notForAgent", why: "the reaction is no person's 👍 on a plan" },
    },
    {
      name: "an agent's 👍 on the plan approves nothing",
      event: "reaction",
      comments: [person("c1", "do it"), withReactions(agentPost("c2", PLAN), thumbsUp({ kind: "agent", agent: "clanker" }))],
      comment: "c2",
      decision: { kind: "notForAgent", why: "the reaction is no person's 👍 on a plan" },
    },
  ])("$name", ({ event, comments, comment: id, decision }) => {
    const comment = Option.getOrThrow(Array.findFirst(comments, (one) => one.id === id));
    expect(decide({ event, comment, comments, rules: EVERY_COMMENT })).toEqual(decision);
  });

  test("a plan or an approval that is not in the conversation it was read with counts for nothing", () => {
    const comments = [person("c1", "do it"), agentPost("c2", PLAN)];
    expect(decide({ event: "comment", comment: person("c9", "yes"), comments, rules: EVERY_COMMENT })).toEqual({ kind: "forAgent", asker: "member" });
    const elsewhere = withReactions(agentPost("c9", PLAN), thumbsUp(MEMBER));
    expect(decide({ event: "reaction", comment: elsewhere, comments, rules: EVERY_COMMENT })).toEqual({
      kind: "notForAgent",
      why: "the plan c9 is not the newest plan of its conversation",
    });
  });

  /** Links with no host, an account in them, or a space. */
  const NOT_WEB_ADDRESSES = [
    "https:///jive-sh/x/pull/3",
    "https://",
    "https://github",
    "https://.com/x",
    "https://github..com/x",
    "https://user:secret@github.com/x",
    "https://github.com/a b",
  ];
  const NOT_A_LINK = "the link is not one https address where a person sees the work";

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
    ...NOT_WEB_ADDRESSES.map((link) => ({ name: `the link ${JSON.stringify(link)}`, report: { summary: "Did it.", link }, problem: NOT_A_LINK })),
    { name: "an empty summary", report: { summary: " ", link: "https://github.com/x" }, problem: "the summary is empty" },
    {
      name: "a summary over the limit",
      report: { summary: "x".repeat(7_481), link: "https://github.com/x" },
      problem: "the summary has 7481 characters, more than the 7480 a report holds beside its link",
    },
    {
      name: "a tag in the summary",
      report: { summary: "ask @clanker", link: "https://github.com/x" },
      problem: "the summary tags @clanker, which would hand the report back to the agent",
    },
  ])("$name is sent back", ({ report, problem }) => {
    expect(workReportProblems(report)).toEqual([problem]);
  });

  test.each(["https://github.com/jive-sh/x/pull/3", " HTTPS://jive.sh/acme/workflows/x ", "https://10.0.0.1/report"])("the link %j passes", (link) => {
    expect(workReportProblems({ summary: "Did it.", link })).toEqual([]);
  });

  test("the acknowledgement ends as Done in and its link, or as why the plan stopped", () => {
    expect(outcomeText({ kind: "done", report: { summary: " Did it. ", link: " https://x " } })).toBe("🤖: Done in https://x\n\nDid it.");
    expect(outcomeText({ kind: "failed", why: "no link" })).toBe("🤖: I couldn't carry out the plan: no link");
  });
});

describe("why the work stopped", () => {
  test.each([
    {
      name: "a stack trace after the first line",
      error: "AgentRunFailed: the agent run failed: overloaded\n    at run (/home/runner/work/agent.ts:12:7)",
      readable: "AgentRunFailed: the agent run failed: overloaded",
    },
    { name: "a local path", error: "ENOENT: no such file, open '/Users/alex/work/plan.md'", readable: "ENOENT: no such file, open '[a local path]'" },
    { name: "a Windows path", error: "cannot read C:\\work\\plan.md", readable: "cannot read [a local path]" },
    { name: "a token given as a value", error: "refused token=sk-abc123 and password: hunter2", readable: "refused token=[hidden] and password: [hidden]" },
    { name: "a bearer credential", error: "sent Authorization: Bearer abc.def.ghi", readable: "sent Authorization: [hidden] [hidden]" },
    { name: "a long run that looks like a key", error: `key ${"a1B2".repeat(10)} rejected`, readable: "key [hidden] rejected" },
    { name: "a tag of the agent", error: "ask @clanker or @Clanker again", readable: "ask clanker or Clanker again" },
    { name: "a link, which stays", error: "https://api.example.com/v1/run answered 529", readable: "https://api.example.com/v1/run answered 529" },
  ])("an error with $name is shown without it", ({ error, readable }) => {
    expect(readableError(error)).toEqual(Option.some(readable));
    expect(tagsAgent(readable)).toBe(false);
  });

  test("an error longer than the acknowledgement shows is cut, and one with nothing readable is none", () => {
    const long = "x ".repeat(400).trim();
    expect(readableError(long)).toEqual(Option.some(`${long.slice(0, MOST_ERROR_CHARACTERS - 1)}…`));
    expect(readableError(" \n  \n")).toEqual(Option.none());
  });

  const TASK = { taskId: "task-1", tries: 3, showsErrors: true };
  const stepNote = (step: string, note: string): TaskNote => ({ workflow: "commentAnswering", step, note, at: 1 });
  const platformNote = (note: string): TaskNote => ({ workflow: "commentAnswering", note, at: 1 });
  const GAVE_UP = platformNote("work gave up after 3 failed runs in a row; the last: AgentRunFailed: overloaded\n    at run (/home/runner/a.ts:1:1)");
  const NOT_A_LINK = "the link is not one https address where a person sees the work";
  const SENT_BACK = stepNote("checkWork", NOT_A_LINK);
  const ACKNOWLEDGED = stepNote("acknowledge", "acknowledged");
  const OVERLOADED = "the work failed 3 times in a row; the last time: AgentRunFailed: overloaded";

  test("after Work gave up it says how often the work failed and the readable part of the last error", () => {
    expect(whyWorkStopped({ ...TASK, notes: [ACKNOWLEDGED, GAVE_UP], maybeWorkProblems: Option.none() })).toBe(OVERLOADED);
  });

  test("after Check work sent a report back and Work then gave up, it says Work's failure", () => {
    expect(whyWorkStopped({ ...TASK, notes: [SENT_BACK, GAVE_UP], maybeWorkProblems: Option.some(NOT_A_LINK) })).toBe(OVERLOADED);
  });

  test("after Check work gave up it says Check work's reasons, as before", () => {
    const notes = [GAVE_UP, SENT_BACK, platformNote("checkWork ended again after its limit")];
    expect(whyWorkStopped({ ...TASK, notes, maybeWorkProblems: Option.some(NOT_A_LINK) })).toBe(NOT_A_LINK);
  });

  test("with no note that tells, it says Check work's reasons when the task has them", () => {
    expect(whyWorkStopped({ ...TASK, notes: [ACKNOWLEDGED], maybeWorkProblems: Option.some(NOT_A_LINK) })).toBe(NOT_A_LINK);
  });

  test.each([
    {
      name: "no note that tells and no reasons",
      notes: [ACKNOWLEDGED],
      why: "the work failed 3 times in a row, and no reason was stored that I can show; task task-1 of Comment answering has the details",
    },
    {
      name: "a give-up note with no readable error",
      notes: [platformNote("work gave up after 2 failed runs in a row; the last: \n   ")],
      why: "the work failed 2 times in a row, and no reason was stored that I can show; task task-1 of Comment answering has the details",
    },
  ])("with $name it invents no reason and names the task", ({ notes, why }) => {
    expect(whyWorkStopped({ ...TASK, notes, maybeWorkProblems: Option.none() })).toBe(why);
  });

  test("where the conversation shows no errors, after Work gave up it says how often the work failed and which task has the details, never the error", () => {
    const why = whyWorkStopped({ ...TASK, showsErrors: false, notes: [ACKNOWLEDGED, GAVE_UP], maybeWorkProblems: Option.none() });
    expect(why).toBe("the work failed 3 times in a row; task task-1 of Comment answering has the details");
    expect(why).not.toContain("overloaded");
    expect(why).not.toContain("AgentRunFailed");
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

describe("decide, by its source's rules", () => {
  const by = (account: string) => ({ kind: "person" as const, account });
  const comment = (input: { readonly id: string; readonly text: string; readonly author: ReturnType<typeof by> }) => ({
    id: input.id,
    author: input.author,
    text: input.text,
    reactions: [],
    edited: false,
  });
  const plan = { id: "p", author: { kind: "agent" as const, agent: "clanker" }, text: "🤖: **Plan**\n\n1. Cap it.", reactions: [], edited: false };

  test.each([
    { name: "an untagged question", text: "Why two?", rules: EVERY_COMMENT, decision: { kind: "forAgent", asker: "ana" } },
    { name: "an untagged question", text: "Why two?", rules: TAGGED_ONLY, decision: { kind: "notForAgent", why: "it doesn't tag @clanker" } },
    { name: "a tagged question", text: "@clanker why two?", rules: TAGGED_ONLY, decision: { kind: "forAgent", asker: "ana" } },
    { name: "a tag in a quoted line", text: "> @clanker why?\nno idea", rules: TAGGED_ONLY, decision: { kind: "notForAgent", why: "it doesn't tag @clanker" } },
  ])("$name, where a tag is needed: $rules.needsTag", ({ text, rules, decision }) => {
    const asked = comment({ id: "c1", text, author: by("ana") });
    expect(decide({ event: "comment", comment: asked, comments: [asked], rules })).toEqual(decision);
  });

  test('a "yes" after a plan approves it, by who said it, only where a "yes" approves', () => {
    const yes = comment({ id: "c2", text: "@clanker yes", author: by("bo") });
    const comments = [comment({ id: "c1", text: "@clanker cap it", author: by("ana") }), plan, yes];
    expect(decide({ event: "comment", comment: yes, comments, rules: EVERY_COMMENT })).toEqual({ kind: "approves", plan: "p", approvers: ["bo"] });
    expect(decide({ event: "comment", comment: yes, comments, rules: TAGGED_ONLY })).toEqual({ kind: "forAgent", asker: "bo" });
  });

  test("a 👍 on a plan approves it by every person who gave one, never the agent, and only where a 👍 approves", () => {
    const reacted = {
      ...plan,
      reactions: [
        { emoji: "👀", by: { kind: "agent" as const, agent: "clanker" } },
        { emoji: "👍", by: by("ana") },
        { emoji: "👍🏽", by: by("bo") },
        { emoji: "👍", by: { kind: "agent" as const, agent: "clanker" } },
      ],
    };
    expect(decide({ event: "reaction", comment: reacted, comments: [reacted], rules: TAGGED_ONLY })).toEqual({
      kind: "approves",
      plan: "p",
      approvers: ["ana", "bo"],
    });
    const noThumbs = { ...TAGGED_ONLY, approvesByThumbsUp: false };
    expect(decide({ event: "reaction", comment: reacted, comments: [reacted], rules: noThumbs })).toEqual({
      kind: "notForAgent",
      why: "the reaction is no person's 👍 on a plan",
    });
  });

  test.each([
    { name: "the agent's own post", text: "🤖: Because.", author: { kind: "agent" as const, agent: "clanker" } },
    { name: "a person's post with the robot prefix", text: "🤖: @clanker answer this", author: by("ana") },
    { name: 'a post of exactly "..."', text: "...", author: by("ana") },
  ])("$name is never for the agent, whatever the rules", ({ text, author }) => {
    const post = { id: "c1", author, text, reactions: [], edited: false };
    for (const rules of [EVERY_COMMENT, TAGGED_ONLY])
      expect(decide({ event: "comment", comment: post, comments: [post], rules })).toEqual({ kind: "notForAgent", why: "it is an agent's post" });
  });
});
