import type { TaskNote } from "@jive-sh/workflow-platform";
import { Array, Option } from "effect";
import type { SourceComment, SourceRules } from "./sources/comment-source";

/**
 * The rules for talking to the agent, carried over from skill-sync's comment watch. Every agent post starts with
 * `🤖:`, so a post that does is never for the agent, whoever wrote it. A plan starts `🤖: **Plan**`, and a person approves
 * it with a reply of "yes" (or "@clanker yes") or a 👍, as its source's rules allow and `decide` says exactly. Pure.
 */

/** The name a comment tags the agent with, without its @. */
export const AGENT = "clanker";
export const AGENT_PREFIX = "🤖:";
export const PLAN_HEADING = "**Plan**";
/** The acknowledgement posted once a plan is approved, which Report outcome edits into "Done in" or why it stopped. */
export const ACKNOWLEDGEMENT = `${AGENT_PREFIX} Plan is approved, working on it...`;
export const DONE_IN = `${AGENT_PREFIX} Done in`;
export const COULD_NOT = `${AGENT_PREFIX} I couldn't carry out the plan:`;
/**
 * What the acknowledgement says of a plan someone edited after the agent posted it: an approval approves the words the
 * person read, and a source doesn't say when a 👍 was given, so no edit of a plan is carried out.
 */
export const PLAN_EDITED = `${COULD_NOT} it was edited after I posted it, so nobody approved what it says now.`;
/** What the acknowledgement says of a plan someone edited between two passes of Work, after the first may have changed files. */
export const PLAN_EDITED_WHILE_WORKING = `${AGENT_PREFIX} I stopped carrying out the plan: it was edited while I was working on it. Some of it may already be done.`;
export const SEEN = "👀";
/** A reply of exactly this is a seen mark, the agent's where a source has no reactions, and another automation's on a person's account. */
export const SEEN_REPLY = "...";
export const APPROVE = "👍";
/** 👍 alone or with a skin tone, which a person means the same way. */
const APPROVALS: ReadonlyArray<string> = [APPROVE, ...["🏻", "🏼", "🏽", "🏾", "🏿"].map((tone) => APPROVE + tone)];
/** The most a source's comment holds, the Jive app's 8000 characters, less room for the prefix and the plan heading. */
export const MOST_REPLY_CHARACTERS = 7_980;

type Comment = SourceComment;

/**
 * Whether a post is an agent's: posted by an agent, starting with 🤖 (with or without the colon), or exactly "...",
 * which another automation on the person's account posts to say it saw a comment.
 */
export const isAgentPost = (comment: Comment): boolean =>
  comment.author.kind === "agent" || comment.text.trimStart().startsWith("🤖") || comment.text.trim() === SEEN_REPLY;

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

const yesPattern = new RegExp(`^(?:@${AGENT}\\s+)?yes[.!]*$`, "i");

/**
 * Whether the words are an approval: the whole text, trimmed, is "yes" in any capitals, optionally after the tag
 * `@clanker` and a space and before full stops or exclamation marks. A longer name holding the tag, a quote, code or any
 * other word makes it none.
 */
export const saysYes = (text: string): boolean => yesPattern.test(text.trim());

/** Whether `plan` is in the conversation and no plan of the agent's follows it there. Pure. */
const isNewestPlan = (input: { readonly plan: string; readonly comments: ReadonlyArray<Comment> }): boolean =>
  Option.exists(
    Array.findFirstIndex(input.comments, (one) => one.id === input.plan),
    (at) => !input.comments.slice(at + 1).some(isPlan),
  );

/**
 * What a comment asks of the workflow. An answer names who asked, and an approval the accounts that gave it: whose right
 * to ask or to approve the source decides.
 */
export type Decision =
  | { readonly kind: "forAgent"; readonly asker: string }
  | { readonly kind: "notForAgent"; readonly why: string }
  | { readonly kind: "approves"; readonly plan: string; readonly approvers: ReadonlyArray<string> };

/**
 * What a new comment or a person's reaction asks, by its source's rules. The approval rule: a comment or reaction
 * approves a plan only when the plan is the agent's post starting `🤖: **Plan**` and no newer plan follows it in its
 * conversation, and either a person (never an agent) has a 👍, in any skin tone, on that plan itself, where the source
 * takes a 👍, or a person's reply whose newest earlier agent post in the conversation is that plan says yes (`saysYes`),
 * where the source takes a "yes". An approval names every person who gave it, for the source to say whose counts.
 * Approving a plan someone already took up is still an approval: Acknowledge ends it `alreadyApproved`. A comment asks
 * nothing when it is an agent's post. Every other person's comment is for the agent: tagged or not on a source where
 * every comment counts, as on a workflow's diagram or in a document, and only tagged on one where it needs the
 * tag. Pure.
 */
export const decide = (input: {
  readonly event: "comment" | "reaction";
  readonly comment: Comment;
  readonly comments: ReadonlyArray<Comment>;
  readonly rules: SourceRules;
}): Decision => {
  const { comment, comments, rules } = input;
  if (input.event === "reaction") {
    const approvers = rules.approvesByThumbsUp
      ? comment.reactions.flatMap((reaction) => (APPROVALS.includes(reaction.emoji) && reaction.by.kind === "person" ? [reaction.by.account] : []))
      : [];
    if (!isPlan(comment) || approvers.length === 0) return { kind: "notForAgent", why: "the reaction is no person's 👍 on a plan" };
    if (!isNewestPlan({ plan: comment.id, comments })) return { kind: "notForAgent", why: `the plan ${comment.id} is not the newest plan of its conversation` };
    return { kind: "approves", plan: comment.id, approvers };
  }
  if (isAgentPost(comment) || comment.author.kind !== "person") return { kind: "notForAgent", why: "it is an agent's post" };
  const { account } = comment.author;
  const maybeAt = Array.findFirstIndex(comments, (one) => one.id === comment.id);
  const maybeNewestAgentPost = Option.flatMap(maybeAt, (at) => Array.findLast(comments.slice(0, at), isAgentPost));
  const maybePlan = Option.filter(
    maybeNewestAgentPost,
    (post) => rules.approvesByYes && isPlan(post) && isNewestPlan({ plan: post.id, comments }) && saysYes(comment.text),
  );
  if (Option.isSome(maybePlan)) return { kind: "approves", plan: maybePlan.value.id, approvers: [account] };
  return rules.needsTag && !tagsAgent(comment.text) ? { kind: "notForAgent", why: `it doesn't tag @${AGENT}` } : { kind: "forAgent", asker: account };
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

/** The style guide for every reply, which Answer writes to and Check style holds drafts to. */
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

/**
 * Whether the link is one https address a person can open: no spaces, a URL whose scheme is https, with no account in
 * it, and a host of at least two non-empty names, such as github.com. Pure.
 */
const isWebAddress = (link: string): boolean => {
  if (!/^https:\/\/\S+$/i.test(link) || !URL.canParse(link)) return false;
  const url = new URL(link);
  const names = url.hostname.split(".");
  return url.protocol === "https:" && url.username === "" && url.password === "" && names.length >= 2 && names.every((name) => name !== "");
};

/** What is wrong with a work report; empty when it may be posted. Pure. */
export const workReportProblems = (report: WorkReport): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  const summary = report.summary.trim();
  if (summary.length === 0) problems.push("the summary is empty");
  if (summary.length > MOST_REPLY_CHARACTERS - 500)
    problems.push(`the summary has ${summary.length} characters, more than the ${MOST_REPLY_CHARACTERS - 500} a report holds beside its link`);
  if (tagsAgent(summary)) problems.push(`the summary tags @${AGENT}, which would hand the report back to the agent`);
  if (!isWebAddress(report.link.trim())) problems.push("the link is not one https address where a person sees the work");
  return problems;
};

/** The acknowledgement as Report outcome leaves it: "Done in" and the link, or why the plan was not carried out. Pure. */
export const outcomeText = (outcome: { readonly kind: "done"; readonly report: WorkReport } | { readonly kind: "failed"; readonly why: string }): string =>
  outcome.kind === "done" ? `${DONE_IN} ${outcome.report.link.trim()}\n\n${outcome.report.summary.trim()}` : `${COULD_NOT} ${outcome.why}`;

/** Whether an acknowledgement already says how the work ended, as Report outcome leaves it (`outcomeText`, `PLAN_EDITED_WHILE_WORKING`). Pure. */
export const tellsOutcome = (text: string): boolean => text.startsWith(DONE_IN) || text.startsWith(COULD_NOT) || text.trim() === PLAN_EDITED_WHILE_WORKING;

/** The most characters of a failed run's error the acknowledgement shows. */
export const MOST_ERROR_CHARACTERS = 300;

/**
 * The note the platform writes on a task when Work's runs fail as often as its retries allow, with how many failed and
 * the last one's error (`fail` in the engine of platform 7.3.0 and 8.6.0). No step writes it, so it names none.
 */
const WORK_GAVE_UP = /^work gave up after (\d+) failed runs in a row; the last: ([\s\S]*)$/;

/** What `readableError` takes out of an error, in order, and what it puts in its place. */
const HIDDEN: ReadonlyArray<readonly [RegExp, string]> = [
  // A local path, on its own or after a quote, a bracket or =.
  [/(^|[\s([{'"`=])(?:[A-Za-z]:\\|~?\/)[^\s)\]}'"`,;]+/g, "$1[a local path]"],
  [/\b(bearer|basic)\s+\S+/gi, "$1 [hidden]"],
  [/\b(token|secret|password|passwd|api[_-]?key|authorization|cookie)(["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, "$1$2[hidden]"],
  // A long run of the characters keys are written in.
  [/[A-Za-z0-9+/_=-]{32,}/g, "[hidden]"],
  // The tag, so the post hands nothing back to the agent.
  [new RegExp(`@(?=${AGENT})`, "gi"), ""],
];

/** Whether a line holds more than spaces. */
const hasWords = (line: string): boolean => line.trim() !== "";

/**
 * What a person may read of a failed run's error: its first line, the stack trace after it dropped, with local paths,
 * values given for a token, secret, password, key or authorization, and long runs that look like a key hidden, the tag
 * taken off @clanker, and cut to `MOST_ERROR_CHARACTERS`. None when nothing is left. Pure.
 */
export const readableError = (error: string): Option.Option<string> => {
  const firstLine = Option.getOrElse(Array.findFirst(error.split("\n"), hasWords), () => "");
  const readable = HIDDEN.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), firstLine).trim();
  if (readable === "") return Option.none();
  if (readable.length <= MOST_ERROR_CHARACTERS) return Option.some(readable);
  return Option.some(`${readable.slice(0, MOST_ERROR_CHARACTERS - 1)}…`);
};

/** What Report outcome knows of work that stopped. */
export interface StoppedWork {
  readonly taskId: string;
  readonly notes: ReadonlyArray<TaskNote>;
  readonly maybeWorkProblems: Option.Option<string>;
  /** How often Work's runs fail before it gives up. */
  readonly tries: number;
  /** Whether the conversation may show the readable part of the last error: only where the organization's members alone read it. */
  readonly showsErrors: boolean;
}

/** Whether Check work wrote the note. */
const isCheckWork = (note: TaskNote): boolean => Option.contains(Option.fromUndefinedOr(note.step), "checkWork");

/** The platform's note that Work gave up, read: how often its runs failed, and the last one's error. */
const gaveUpOf = (note: TaskNote): Option.Option<RegExpExecArray> => {
  if (Option.isSome(Option.fromUndefinedOr(note.step))) return Option.none();
  return Option.fromNullishOr(WORK_GAVE_UP.exec(note.note));
};

/** What Report outcome says when no readable reason was stored: how often the work failed, and which task has the details. */
const unexplained = (input: { readonly taskId: string; readonly times: string }): string => {
  return `the work failed ${input.times} times in a row, and no reason was stored that I can show; task ${input.taskId} of Comment answering has the details`;
};

/**
 * Why the approved work stopped, as Report outcome says it, from the task's newest note that tells: Check work sending the
 * report back, whose `workProblems` it says as before, or the platform's note that Work's runs failed as often as they may,
 * of which it says how often and the readable part of the last error, where the conversation may show errors
 * (`showsErrors`). When it finds neither, it says Check work's `workProblems` if the task has them. Otherwise, when the
 * last error has nothing readable, or where the conversation may show no error, it says only how often the work failed
 * and which task has the details, and invents no reason. Pure.
 */
export const whyWorkStopped = (input: StoppedWork): string => {
  const { taskId } = input;
  const maybeNewest = Array.findLast(input.notes, (note) => isCheckWork(note) || Option.isSome(gaveUpOf(note)));
  // Check work is the one writer of workProblems, so a task whose notes don't tell still has its reasons there.
  const checkWorkSaid = Option.getOrElse(input.maybeWorkProblems, () => unexplained({ taskId, times: String(input.tries) }));
  if (Option.exists(maybeNewest, isCheckWork)) return checkWorkSaid;
  const maybeGaveUp = Option.flatMap(maybeNewest, gaveUpOf);
  if (Option.isNone(maybeGaveUp)) return checkWorkSaid;
  const times = Option.getOrElse(Array.get(maybeGaveUp.value, 1), () => String(input.tries));
  if (!input.showsErrors) return `the work failed ${times} times in a row; task ${taskId} of Comment answering has the details`;
  const maybeReadable = Option.flatMap(Array.get(maybeGaveUp.value, 2), readableError);
  if (Option.isNone(maybeReadable)) return unexplained({ taskId, times });
  return `the work failed ${times} times in a row; the last time: ${maybeReadable.value}`;
};
