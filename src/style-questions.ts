import { Array, Effect, Option, Record } from "effect";
import type { ChoiceQuestion } from "jive-resource-provider-classifier/client/index.ts";
import { partsOf, quoted, type ReplyPart } from "./rules";

/**
 * What Check style asks Jev about a draft, and what each answer means. Each question's first option passes; any other
 * sends the draft back with that option's reason. The wording is the same as skill-sync's comment watch asks.
 */
interface StyleQuestion {
  readonly instructions: (part: string) => string;
  readonly passing: { readonly label: string; readonly criteria: string };
  readonly failing: Readonly<Record<string, { readonly criteria: string; readonly reason: string }>>;
}

/** The questions asked of each part, by name. */
const PART_QUESTIONS: Readonly<Record<"need" | "plain" | "links", StyleQuestion>> = {
  need: {
    instructions: (part) =>
      `This is one part of a reply an agent posts to a person's comment; the person reviews hundreds of these at once. What does this part hold? The part: "${part}"`,
    passing: {
      label: "needed",
      criteria: "Something the person needs to understand or approve: an answer, a change that will be made, or a decision left to them.",
    },
    failing: {
      unchanged: { criteria: "What stays the same, is not affected or needs no change.", reason: "says what stays unchanged: cut it" },
      mechanics: {
        criteria: "How the work is carried out, or why it is done that way, beyond what the person needs to approve it.",
        reason: "explains mechanics they don't need to approve: keep only the change",
      },
      restated: {
        criteria: "Something the person already said or knows, or that another part of the reply already says.",
        reason: "restates what they said or what another part says: cut it",
      },
    },
  },
  plain: {
    instructions: (part) => `How does this part read to someone who has not seen the work? The part: "${part}"`,
    passing: { label: "plain", criteria: "Plain English in complete sentences, understood without any other context." },
    failing: {
      jargon: {
        criteria: "Uses a term, internal name or id the reader can't know, with no link and no explanation; a linked name is fine.",
        reason: "uses jargon or internal ids without a link: say it plainly or link it",
      },
      fragments: { criteria: "Notes or fragments rather than complete sentences.", reason: "is notes, not sentences: write it as sentences" },
      tangled: { criteria: "Long or tangled sentences that take more than one reading.", reason: "is hard to follow: split or shorten its sentences" },
    },
  },
  links: {
    instructions: (part) => `Does this part link what it names? The part: "${part}"`,
    passing: { label: "linked", criteria: "Every heading, doc tab, file, commit or pull request it names is a link, or it names none." },
    failing: {
      described: {
        criteria: "It names or describes where something is (a heading, a doc tab, a file, a commit, a pull request) without linking to it.",
        reason: "names or describes where something is without linking it: link it instead",
      },
    },
  },
};

/** The question asked of the whole reply. */
const WHOLE_QUESTION: StyleQuestion = {
  instructions: () => "Does any part of this reply repeat another, or could a part be dropped without the person losing anything they need?",
  passing: { label: "short", criteria: "No: each part says something the others do not, and the person needs each one." },
  failing: {
    longer: {
      criteria: "Yes: two parts say the same thing, or a part adds nothing the person needs.",
      reason: "The reply as a whole could say the same in fewer words: merge or cut parts",
    },
  },
};

/** One question of one draft: its key in the request, what it asks, and how a failing answer reads. */
interface Asked {
  readonly key: string;
  readonly question: ChoiceQuestion;
  readonly passing: string;
  /** Why that option sends the draft back; none for an option the question doesn't have. */
  readonly reasonOf: (label: string) => Option.Option<string>;
}

const choiceOf = (input: { readonly question: StyleQuestion; readonly part: string }): ChoiceQuestion => ({
  type: "choice",
  instructions: input.question.instructions(input.part),
  criteria: {
    [input.question.passing.label]: input.question.passing.criteria,
    ...Object.fromEntries(Object.entries(input.question.failing).map(([label, option]) => [label, option.criteria])),
  },
});

const reasonIn = (input: { readonly question: StyleQuestion; readonly label: string }) =>
  Option.map(Record.get(input.question.failing, input.label), ({ reason }) => reason);

const askedOfPart = (part: ReplyPart): ReadonlyArray<Asked> =>
  Object.entries(PART_QUESTIONS).map(([name, question]) => ({
    key: `${part.kind.toLowerCase()}${part.number}_${name}`,
    question: choiceOf({ question, part: part.text }),
    passing: question.passing.label,
    reasonOf: (label) =>
      Option.map(reasonIn({ question, label }), (reason) => `${part.kind} ${part.number} (${quoted({ text: part.text, most: 60 })}): ${reason}`),
  }));

/** Every question asked of a draft's text: three of each part, then one of the whole reply. Pure. */
const askedOf = (text: string): ReadonlyArray<Asked> => [
  ...partsOf(text).flatMap(askedOfPart),
  {
    key: "reply_short",
    question: choiceOf({ question: WHOLE_QUESTION, part: text }),
    passing: WHOLE_QUESTION.passing.label,
    reasonOf: (label) => reasonIn({ question: WHOLE_QUESTION, label }),
  },
];

/** The questions of one Jev request about a draft's text, by key. Pure. */
export const styleQuestions = (text: string): Readonly<Record<string, ChoiceQuestion>> =>
  Object.fromEntries(askedOf(text).map((asked) => [asked.key, asked.question]));

/**
 * Why Jev's answers send the draft back, one reason per question whose chosen option isn't its passing one. The
 * classifier's client already refuses answers missing a question or choosing outside its options; one that got here fails.
 */
export const styleProblems = Effect.fn(function* (input: { readonly text: string; readonly answers: Readonly<Record<string, { readonly choice: string }>> }) {
  const problems = yield* Effect.forEach(askedOf(input.text), ({ key, passing, reasonOf }) =>
    Effect.gen(function* () {
      const { choice } = yield* Effect.fromOption(Record.get(input.answers, key), () => `the classifier gave no answer for ${key}`);
      if (choice === passing) return Option.none();
      return Option.some(yield* Effect.fromOption(reasonOf(choice), () => `the classifier chose ${choice} for ${key}, which is none of its options`));
    }),
  );
  return Array.getSomes(problems);
});
