import { describe, expect, test } from "bun:test";
import { Array, Effect, Option, Record } from "effect";
import { styleProblems, styleQuestions } from "./style-questions";

const REPLY = "Here is the plan.\n\n- Rename Check reply to Verify.";
const PART = "Rename Check reply to Verify.";
const LONG_PART = "Rename Check reply to Verify, and move its cap from two travels to three travels.";

type Choices = Readonly<Record<string, string>>;

/** Every question answered with its first option, except those `choices` names. */
const answering = (input: { readonly text: string; readonly choices: Choices }) =>
  Record.map(styleQuestions(input.text), ({ criteria }, key) => ({
    choice: Option.getOrThrow(Option.orElse(Record.get(input.choices, key), () => Array.head(Object.keys(criteria)))),
  }));

/** What is wrong with a draft that got these choices, and the passing one for every other question. */
const problemsWith = (input: { readonly text: string; readonly choices: Choices }) =>
  Effect.runSync(styleProblems({ text: input.text, answers: answering(input) }));

describe("the questions Check style asks Jev", () => {
  test("three of each part, numbered within its kind, then one of the whole reply", () => {
    expect(Object.keys(styleQuestions(REPLY))).toEqual([
      "paragraph1_need",
      "paragraph1_plain",
      "paragraph1_links",
      "bullet1_need",
      "bullet1_plain",
      "bullet1_links",
      "reply_short",
    ]);
  });

  test("each question quotes its part, and lists its passing option first", () => {
    const asked = (key: string) => Option.getOrThrow(Record.get(styleQuestions(REPLY), key));
    expect(asked("bullet1_need")).toEqual({
      type: "choice",
      instructions: `This is one part of a reply an agent posts to a person's comment; the person reviews hundreds of these at once. What does this part hold? The part: "${PART}"`,
      criteria: Record.map(
        {
          needed: "Something the person needs to understand or approve: an answer, a change that will be made, or a decision left to them.",
          unchanged: "What stays the same, is not affected or needs no change.",
          mechanics: "How the work is carried out, or why it is done that way, beyond what the person needs to approve it.",
          restated: "Something the person already said or knows, or that another part of the reply already says.",
        },
        (criteria) => Option.some(criteria),
      ),
    });
    expect(asked("bullet1_plain").instructions).toBe(`How does this part read to someone who has not seen the work? The part: "${PART}"`);
    expect(Object.keys(asked("bullet1_plain").criteria)).toEqual(["plain", "jargon", "fragments", "tangled"]);
    expect(asked("bullet1_plain").criteria).toHaveProperty(
      "jargon",
      Option.some("Uses a term, internal name or id the reader can't know, with no link and no explanation; a linked name is fine."),
    );
    expect(asked("bullet1_links").instructions).toBe(`Does this part link what it names? The part: "${PART}"`);
    expect(Object.keys(asked("bullet1_links").criteria)).toEqual(["linked", "described"]);
    expect(asked("reply_short")).toEqual({
      type: "choice",
      instructions: "Does any part of this reply repeat another, or could a part be dropped without the person losing anything they need?",
      criteria: {
        short: Option.some("No: each part says something the others do not, and the person needs each one."),
        longer: Option.some("Yes: two parts say the same thing, or a part adds nothing the person needs."),
      },
    });
  });
});

describe("what Jev's answers mean", () => {
  test("every passing option sends nothing back", () => {
    expect(problemsWith({ text: REPLY, choices: {} })).toEqual([]);
  });

  test.each([
    { key: "bullet1_need", choice: "unchanged", reason: "says what stays unchanged: cut it" },
    { key: "bullet1_need", choice: "mechanics", reason: "explains mechanics they don't need to approve: keep only the change" },
    { key: "bullet1_need", choice: "restated", reason: "restates what they said or what another part says: cut it" },
    { key: "bullet1_plain", choice: "jargon", reason: "uses jargon or internal ids without a link: say it plainly or link it" },
    { key: "bullet1_plain", choice: "fragments", reason: "is notes, not sentences: write it as sentences" },
    { key: "bullet1_plain", choice: "tangled", reason: "is hard to follow: split or shorten its sentences" },
    { key: "bullet1_links", choice: "described", reason: "names or describes where something is without linking it: link it instead" },
  ])("$key answered $choice sends the bullet back", ({ key, choice, reason }) => {
    expect(problemsWith({ text: REPLY, choices: { [key]: choice } })).toEqual([`Bullet 1 ("${PART}"): ${reason}`]);
  });

  test("a longer whole reply is sent back as a whole", () => {
    expect(problemsWith({ text: REPLY, choices: { reply_short: "longer" } })).toEqual([
      "The reply as a whole could say the same in fewer words: merge or cut parts",
    ]);
  });

  test("each failure has its own reason, a paragraph's named as one and a long part cut at 60 characters", () => {
    const text = `Here is the plan.\n\n- ${LONG_PART}`;
    expect(problemsWith({ text, choices: { paragraph1_need: "restated", bullet1_plain: "tangled", reply_short: "longer" } })).toEqual([
      'Paragraph 1 ("Here is the plan."): restates what they said or what another part says: cut it',
      `Bullet 1 ("${LONG_PART.slice(0, 60)}…"): is hard to follow: split or shorten its sentences`,
      "The reply as a whole could say the same in fewer words: merge or cut parts",
    ]);
  });

  test.each([
    { name: "no answer", answers: {}, problem: "the classifier gave no answer for paragraph1_need" },
    {
      name: "an answer outside the options",
      answers: answering({ text: REPLY, choices: { bullet1_plain: "poetic" } }),
      problem: "the classifier chose poetic for bullet1_plain, which is none of its options",
    },
  ])("$name fails instead of passing the draft", ({ answers, problem }) => {
    expect(Effect.runSync(Effect.flip(styleProblems({ text: REPLY, answers })))).toBe(problem);
  });
});
