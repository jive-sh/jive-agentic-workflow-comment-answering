import type { WorkflowComments } from "@jive-sh/workflow-platform"

/**
 * Alex's rules for talking to the agent, carried over from skill-sync's comment watch. Every agent post starts with
 * `🤖:`, so a post that does is never for the agent, whoever wrote it. A plan starts `🤖: **Plan**`, and a person approves
 * it with a reply of "yes" (or "@clanker yes") or a 👍. Pure.
 */

/** The name a comment tags the agent with, without its @. */
export const AGENT = "clanker"
export const AGENT_PREFIX = "🤖:"
export const PLAN_HEADING = "**Plan**"
export const SEEN = "👀"
export const APPROVE = "👍"
/** The most a source's comment holds, the Jive app's 8000 characters, less room for the prefix and the plan heading. */
export const MOST_REPLY_CHARACTERS = 7_980
/** How many drafts the agent writes for one comment before Check reply gives up. */
export const MOST_DRAFTS = 3

type Comment = WorkflowComments.WorkflowComment

/**
 * Whether a post is an agent's: posted by an agent, starting with 🤖 (with or without the colon), or exactly "...",
 * which another automation on Alex's account posts to say it saw a comment.
 */
export const isAgentPost = (comment: Comment): boolean =>
  comment.author.kind === "agent" || comment.text.trimStart().startsWith("🤖") || comment.text.trim() === "..."

/** Whether a post is an agent's plan. */
export const isPlan = (comment: Comment): boolean => comment.author.kind === "agent" && comment.text.startsWith(`${AGENT_PREFIX} ${PLAN_HEADING}`)

/** The text with quoted lines (`> `), fenced code blocks and inline code taken out, where a tag doesn't count. */
const outsideQuotesAndCode = (text: string): string =>
  text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n")

const tagPattern = new RegExp(`(^|[^\\w@.])@${AGENT}(?![\\w-]|\\.\\w)`, "i")

/** Whether the text tags the agent: `@clanker` in any capitals, not inside a longer name, a quoted line or code. */
export const tagsAgent = (text: string): boolean => tagPattern.test(outsideQuotesAndCode(text))

/** Whether the words are an approval: "yes", alone or after the tag, in any capitals, with trailing punctuation. */
export const saysYes = (text: string): boolean =>
  text
    .replace(new RegExp(`@${AGENT}`, "ig"), "")
    .trim()
    .replace(/[.!]+$/, "")
    .toLowerCase() === "yes"

/** What a comment asks of the workflow. */
export type Decision = { readonly kind: "forAgent" } | { readonly kind: "notForAgent"; readonly why: string } | { readonly kind: "approves"; readonly plan: string }

/**
 * What a new comment or a person's reaction asks. A reaction asks something only when it is a person's 👍 on an agent's
 * plan. A comment asks nothing when it is an agent's post. A person's "yes" replying in a conversation whose newest agent
 * post is a plan approves that plan. Every other person's comment on a workflow's diagram is for the agent, tagged or
 * not, as in a Google Doc. Pure.
 */
export const decide = (input: { readonly event: "comment" | "reaction"; readonly comment: Comment; readonly comments: ReadonlyArray<Comment> }): Decision => {
  const { comment } = input
  if (input.event === "reaction") {
    const approvedByPerson = comment.reactions.some((reaction) => reaction.emoji === APPROVE && reaction.by.kind === "person")
    return isPlan(comment) && approvedByPerson ? { kind: "approves", plan: comment.id } : { kind: "notForAgent", why: "the reaction is no person's 👍 on a plan" }
  }
  if (isAgentPost(comment)) return { kind: "notForAgent", why: "it is an agent's post" }
  const earlier = input.comments.slice(0, Math.max(0, input.comments.findIndex((one) => one.id === comment.id)))
  const newestAgentPost = [...earlier].reverse().find(isAgentPost)
  if (newestAgentPost !== undefined && isPlan(newestAgentPost) && saysYes(comment.text)) return { kind: "approves", plan: newestAgentPost.id }
  return { kind: "forAgent" }
}

/** A draft as the agent writes it. */
export interface Draft {
  readonly kind: "answer" | "plan"
  readonly text: string
}

/** What is wrong with a draft, in words the agent can act on; empty when it may be posted. Pure. */
export const draftProblems = (draft: Draft): ReadonlyArray<string> => {
  const problems: Array<string> = []
  const text = draft.text.trim()
  if (text.length === 0) problems.push("the text is empty")
  if (text.length > MOST_REPLY_CHARACTERS) problems.push(`the text has ${text.length} characters, more than the ${MOST_REPLY_CHARACTERS} a reply holds`)
  if (text.startsWith("🤖")) problems.push("the text starts with 🤖, which the workflow adds itself")
  if (text.startsWith(PLAN_HEADING)) problems.push(`the text starts with ${PLAN_HEADING}, which the workflow adds to a plan itself`)
  if (tagsAgent(text)) problems.push(`the text tags @${AGENT}, which would hand the reply back to the agent`)
  return problems
}

/** The reply as it is posted: the agent prefix, and the plan heading on a plan. Pure. */
export const replyText = (draft: Draft): string =>
  draft.kind === "plan" ? `${AGENT_PREFIX} ${PLAN_HEADING}\n\n${draft.text.trim()}` : `${AGENT_PREFIX} ${draft.text.trim()}`

/** The key a comment's reply is posted under, so posting it again posts nothing. Pure. */
export const replyKey = (comment: string): string => `reply:${comment}`
