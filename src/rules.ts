import type { WorkflowComments } from "@jive-sh/workflow-platform";
import { Array, Option } from "effect";

/**
 * Alex's rules for talking to the agent, carried over from skill-sync's comment watch. Every agent post starts with
 * `🤖:`, so a post that does is never for the agent, whoever wrote it. A plan starts `🤖: **Plan**`, and a person approves
 * it with a reply of "yes" (or "@clanker yes") or a 👍. Pure.
 */

/** The name a comment tags the agent with, without its @. */
export const AGENT = "clanker";
export const AGENT_PREFIX = "🤖:";
export const PLAN_HEADING = "**Plan**";
/** The acknowledgement posted once a plan is approved, which Report outcome edits into "Done in" or why it stopped. */
export const ACKNOWLEDGEMENT = `${AGENT_PREFIX} Plan is approved, working on it...`;
export const DONE_IN = `${AGENT_PREFIX} Done in`;
export const COULD_NOT = `${AGENT_PREFIX} I couldn't carry out the plan:`;
export const SEEN = "👀";
export const APPROVE = "👍";
/** 👍 alone or with a skin tone, which a person means the same way. */
const APPROVALS: ReadonlyArray<string> = [APPROVE, ...["🏻", "🏼", "🏽", "🏾", "🏿"].map((tone) => APPROVE + tone)];
/** The most a source's comment holds, the Jive app's 8000 characters, less room for the prefix and the plan heading. */
export const MOST_REPLY_CHARACTERS = 7_980;

type Comment = WorkflowComments.WorkflowComment;

/**
 * Whether a post is an agent's: posted by an agent, starting with 🤖 (with or without the colon), or exactly "...",
 * which another automation on Alex's account posts to say it saw a comment.
 */
export const isAgentPost = (comment: Comment): boolean =>
  comment.author.kind === "agent" || comment.text.trimStart().startsWith("🤖") || comment.text.trim() === "...";

/** Whether a post is an agent's plan. */
export const isPlan = (comment: Comment): boolean => comment.author.kind === "agent" && comment.text.startsWith(`${AGENT_PREFIX} ${PLAN_HEADING}`);

/** The text with quoted lines (`> `), fenced code blocks and inline code taken out, where a tag doesn't count. */
const outsideQuotesAndCode = (text: string): string =>
  text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n");

const tagPattern = new RegExp(`(^|[^\\w@.])@${AGENT}(?![\\w-]|\\.\\w)`, "i");

/** Whether the text tags the agent: `@clanker` in any capitals, not inside a longer name, a quoted line or code. */
export const tagsAgent = (text: string): boolean => tagPattern.test(outsideQuotesAndCode(text));

/** Whether the words are an approval: "yes", alone or after the tag, in any capitals, with trailing punctuation. */
export const saysYes = (text: string): boolean =>
  text
    .replace(new RegExp(`@${AGENT}`, "ig"), "")
    .trim()
    .replace(/[.!]+$/, "")
    .toLowerCase() === "yes";

/** Whether a post is the acknowledgement of an approved plan, as posted or as Report outcome edited it. */
export const isAcknowledgement = (comment: Comment): boolean =>
  comment.author.kind === "agent" && [ACKNOWLEDGEMENT, DONE_IN, COULD_NOT].some((start) => comment.text.startsWith(start));

/** Whether the plan was already approved and taken up: an acknowledgement follows it in its conversation. Pure. */
export const alreadyTakenUp = (input: { readonly plan: string; readonly comments: ReadonlyArray<Comment> }): boolean => {
  const maybeAt = Array.findFirstIndex(input.comments, (one) => one.id === input.plan);
  return Option.exists(maybeAt, (at) => input.comments.slice(at + 1).some(isAcknowledgement));
};

/** What a comment asks of the workflow. */
export type Decision =
  { readonly kind: "forAgent" } | { readonly kind: "notForAgent"; readonly why: string } | { readonly kind: "approves"; readonly plan: string };

/**
 * What a new comment or a person's reaction asks. A reaction asks something only when it is a person's 👍 on an agent's
 * plan. A comment asks nothing when it is an agent's post. A person's "yes" replying in a conversation whose newest agent
 * post is a plan approves that plan. Every other person's comment on a workflow's diagram is for the agent, tagged or
 * not, as in a Google Doc. Pure.
 */
export const decide = (input: { readonly event: "comment" | "reaction"; readonly comment: Comment; readonly comments: ReadonlyArray<Comment> }): Decision => {
  const { comment } = input;
  const approving = (plan: string): Decision =>
    alreadyTakenUp({ plan, comments: input.comments }) ? { kind: "notForAgent", why: `the plan ${plan} was already approved` } : { kind: "approves", plan };
  if (input.event === "reaction") {
    const approvedByPerson = comment.reactions.some((reaction) => APPROVALS.includes(reaction.emoji) && reaction.by.kind === "person");
    return isPlan(comment) && approvedByPerson ? approving(comment.id) : { kind: "notForAgent", why: "the reaction is no person's 👍 on a plan" };
  }
  if (isAgentPost(comment)) return { kind: "notForAgent", why: "it is an agent's post" };
  const maybeAt = Array.findFirstIndex(input.comments, (one) => one.id === comment.id);
  const maybeNewestAgentPost = Option.flatMap(maybeAt, (at) => Array.findLast(input.comments.slice(0, at), isAgentPost));
  const maybePlan = Option.filter(maybeNewestAgentPost, (post) => isPlan(post) && saysYes(comment.text));
  return Option.match(maybePlan, { onNone: () => ({ kind: "forAgent" }), onSome: (plan) => approving(plan.id) });
};

/** A draft as the agent writes it. */
export interface Draft {
  readonly kind: "answer" | "plan";
  readonly text: string;
}

/** What is wrong with a draft, in words the agent can act on; empty when it may be posted. Pure. */
export const draftProblems = (draft: Draft): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  const text = draft.text.trim();
  if (text.length === 0) problems.push("the text is empty");
  if (text.length > MOST_REPLY_CHARACTERS) problems.push(`the text has ${text.length} characters, more than the ${MOST_REPLY_CHARACTERS} a reply holds`);
  if (text.startsWith("🤖")) problems.push("the text starts with 🤖, which the workflow adds itself");
  if (text.startsWith(PLAN_HEADING)) problems.push(`the text starts with ${PLAN_HEADING}, which the workflow adds to a plan itself`);
  if (tagsAgent(text)) problems.push(`the text tags @${AGENT}, which would hand the reply back to the agent`);
  return problems;
};

/** The most sentences a bullet may hold: a person reviews hundreds of replies at once, and links carry the detail. */
export const SENTENCES_PER_BULLET = 2;

/** Alex's style guide for every reply, which Answer writes to and Check style holds drafts to. */
export const STYLE_GUIDE = `- As short as possible while complete: only what the person needs to understand or approve; never what stays unchanged, mechanics, or restated context.
- Plain English a reader understands cold: complete sentences, no jargon or internal ids without a link.
- Each bullet at most ${SENTENCES_PER_BULLET} sentences.
- Links what it names (a heading, a doc tab, a file, a commit, a PR) instead of describing where it is.`;

/** A line that starts a bullet: `-`, `*` or `+`, or a number and a dot or bracket. */
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+/;

/** One part of a reply: a bullet with the lines that continue it, or a paragraph outside bullets, numbered within its kind. */
export interface ReplyPart {
  readonly kind: "Bullet" | "Paragraph";
  readonly number: number;
  readonly text: string;
}

/**
 * The parts of a reply, in order. A bullet starts at a bullet line and the non-blank lines after it continue it; a
 * paragraph is non-blank lines outside a bullet; a blank line ends either. A part that is only the plan heading is no
 * part. Pure.
 */
export const partsOf = (text: string): ReadonlyArray<ReplyPart> => {
  const blocks: Array<{ readonly kind: ReplyPart["kind"]; readonly lines: Array<string> }> = [];
  let isBlockOpen = false;
  for (const line of text.split("\n")) {
    const words = line.trim();
    if (BULLET.test(line)) blocks.push({ kind: "Bullet", lines: [line.replace(BULLET, "")] });
    else if (words !== "" && !isBlockOpen) blocks.push({ kind: "Paragraph", lines: [words] });
    else if (words !== "") for (const open of blocks.slice(-1)) open.lines.push(words);
    isBlockOpen = words !== "";
  }
  const numbered = { Bullet: 0, Paragraph: 0 };
  return blocks
    .map((block) => ({ kind: block.kind, text: block.lines.join(" ") }))
    .filter((part) => part.text.trim() !== PLAN_HEADING)
    .map((part) => ({ ...part, number: ++numbered[part.kind] }));
};

/** The bullets of a text, each with the lines that continue it, up to a blank line or the next bullet. Pure. */
export const bulletsOf = (text: string): ReadonlyArray<string> =>
  partsOf(text)
    .filter((part) => part.kind === "Bullet")
    .map((part) => part.text);

/** Sentences in a bullet: the full stops, question and exclamation marks that end one, outside links and code. Pure. */
export const sentencesIn = (bullet: string): number => {
  const prose = bullet
    .replace(/`[^`]*`/g, "code")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    // A full stop right after a link ends its sentence; it is no part of the link.
    .replace(/<?https?:\/\/\S+?>?(?=[.!?]*(?:[\s)]|$))/g, "link");
  return Math.max(1, [...prose.matchAll(/[.!?]+(?=\s|$)/g)].length);
};

/** `text` cut to `most` characters, with … when it was longer. Pure. */
export const quoted = (input: { readonly text: string; readonly most: number }): string =>
  `"${input.text.slice(0, input.most)}${input.text.length > input.most ? "…" : ""}"`;

/** Each bullet of a draft that holds more than its sentences, in words the agent can act on. Pure. */
export const bulletProblems = (text: string): ReadonlyArray<string> =>
  bulletsOf(text)
    .filter((bullet) => sentencesIn(bullet) > SENTENCES_PER_BULLET)
    .map((bullet) => `a bullet holds at most ${SENTENCES_PER_BULLET} sentences; this one holds ${sentencesIn(bullet)}: ${quoted({ text: bullet, most: 80 })}`);

/** The reply as it is posted: the agent prefix, and the plan heading on a plan. Pure. */
export const replyText = (draft: Draft): string =>
  draft.kind === "plan" ? `${AGENT_PREFIX} ${PLAN_HEADING}\n\n${draft.text.trim()}` : `${AGENT_PREFIX} ${draft.text.trim()}`;

/** The key a comment's reply is posted under, so posting it again posts nothing. Pure. */
export const replyKey = (comment: string): string => `reply:${comment}`;

/** The key a plan's acknowledgement is posted under: one per plan, however many approvals it gets. Pure. */
export const acknowledgementKey = (plan: string): string => `ack:${plan}`;

/** What the agent reports of approved work: what it did, and where a person sees it. */
export interface WorkReport {
  readonly summary: string;
  readonly link: string;
}

/** What is wrong with a work report; empty when it may be posted. Pure. */
export const workReportProblems = (report: WorkReport): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  const summary = report.summary.trim();
  if (summary.length === 0) problems.push("the summary is empty");
  if (summary.length > MOST_REPLY_CHARACTERS - 500)
    problems.push(`the summary has ${summary.length} characters, more than the ${MOST_REPLY_CHARACTERS - 500} a report holds beside its link`);
  if (tagsAgent(summary)) problems.push(`the summary tags @${AGENT}, which would hand the report back to the agent`);
  if (!/^https:\/\/[^\s]+$/.test(report.link.trim())) problems.push("the link is not one https address where a person sees the work");
  return problems;
};

/** The acknowledgement as Report outcome leaves it: "Done in" and the link, or why the plan was not carried out. Pure. */
export const outcomeText = (outcome: { readonly kind: "done"; readonly report: WorkReport } | { readonly kind: "failed"; readonly why: string }): string =>
  outcome.kind === "done" ? `${DONE_IN} ${outcome.report.link.trim()}\n\n${outcome.report.summary.trim()}` : `${COULD_NOT} ${outcome.why}`;
