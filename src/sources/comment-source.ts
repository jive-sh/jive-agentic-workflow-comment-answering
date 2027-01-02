import { Data, type Effect } from "effect";

/** Who wrote a comment or gave a reaction: a person, by the account the source knows them by, or the agent. */
export type SourceAuthor = { readonly kind: "person"; readonly account: string } | { readonly kind: "agent"; readonly agent: string };

/** One comment as every source gives it: its id in the source, who wrote it, its words, and who reacted how. */
export interface SourceComment {
  readonly id: string;
  readonly author: SourceAuthor;
  readonly text: string;
  readonly reactions: ReadonlyArray<{ readonly emoji: string; readonly by: SourceAuthor }>;
  /**
   * Whether its words were changed after it was posted, as the source says: it keeps when a comment was last edited, or
   * when it was posted and last changed, and tells no more, such as who made the change. The agent never edits a plan,
   * so a plan that was edited was changed by someone else.
   */
  readonly edited: boolean;
}

/** What the agent reads of what a conversation is on, once, cached across its runs. */
export interface PlaceContext {
  /** Its words as the agent reads them: "The pull request's description:\n…". */
  readonly text: string;
  /** What it is, in words that name it in a sentence: "the pull request's description". */
  readonly name: string;
  /**
   * Whether only people who may always ask the agent wrote it: those who may change what the conversation is on, such as
   * the organization's members who change a workflow's graph. A pull request's description is whoever opened it, whom
   * the git host doesn't name.
   */
  readonly byOwners: boolean;
}

/** What a conversation is on, as the agent is told. */
export interface CommentPlace {
  /** What the comment is on, in words that follow "The comment is on". */
  readonly description: string;
  /** Where a person sees the conversation. */
  readonly link: string;
  /** What the agent reads of it: the graph of a workflow's version, or a pull request's description. */
  readonly context: PlaceContext;
}

/** One comment, the conversation it is in (root first), and what that conversation is on. */
export interface SourceConversation {
  readonly place: CommentPlace;
  /** The conversation's id, which a reply names. */
  readonly conversation: string;
  readonly comment: SourceComment;
  readonly comments: ReadonlyArray<SourceComment>;
}

/** The rules a source's people talk to the agent by. */
export interface SourceRules {
  /** Whether a person's comment is for the agent only when it tags `@clanker`; otherwise every one is. */
  readonly needsTag: boolean;
  /** Whether a reply of "yes" after the agent's plan approves it. */
  readonly approvesByYes: boolean;
  /** Whether a person's 👍 on the agent's plan approves it. */
  readonly approvesByThumbsUp: boolean;
}

/** The words the agent's instructions use for a source, each a sentence or the part of one it names. */
export interface SourceWords {
  /** What the comments are on, after "comments on": "a Jive workflow's diagram". */
  readonly on: string;
  /** What each comment is on, in sentences that follow the first one. */
  readonly orientation: string;
  /** What the agent is given to read besides the conversation: "the graph". */
  readonly given: string;
  /** A sentence on how to name what the agent reads, ending the question bullet; empty when there is none. */
  readonly naming: string;
  /** How a person approves a plan, as one sentence. */
  readonly approval: string;
}

/** A comment the source has, but not on what this workflow is bound to, or no longer there: it is for no step of this workflow. */
export class CommentElsewhere extends Data.TaggedError("CommentElsewhere")<{ readonly comment: string; readonly why: string }> {
  override get message() {
    return `the comment ${this.comment} is not this workflow's: ${this.why}`;
  }
}

/** A call on a source that failed or answered outside its contract; the run fails and is tried again. */
export class CommentSourceFailed extends Data.TaggedError("CommentSourceFailed")<{ readonly call: string; readonly cause: unknown }> {
  override get message() {
    return `the comment source's ${this.call} failed: ${String(this.cause)}`;
  }
}

/**
 * Where comments come from, as the steps that answer them use it, the same for every source: the platform's diagram
 * comments, or a provider's conversations, such as a repository's pull requests. Each write is the agent's own, and goes
 * to the conversation the source read, never one a comment's text names.
 */
export interface ICommentSource<Failure> {
  readonly rules: SourceRules;
  readonly words: SourceWords;
  /**
   * Whether a post may show what a failed run's error says: only where the organization's members alone read the
   * conversation. Elsewhere, such as a public pull request, no filter catches every secret, so the agent says only that the
   * work failed and which task has the details.
   */
  readonly showsErrors: boolean;
  /** The comment, its conversation and what it is on; `CommentElsewhere` for a comment that isn't this workflow's. */
  read(input: { readonly comment: string }): Effect.fn.Return<SourceConversation, CommentElsewhere | Failure>;
  /** Shows that the agent took the comment, or takes that off once it replied; either twice changes nothing. */
  markSeen(input: { readonly comment: string; readonly on: boolean }): Effect.fn.Return<void, Failure>;
  /** Posts the agent's reply in a conversation once per `key`: again with the same key posts nothing and answers the first, `created: false`. */
  reply(input: {
    readonly conversation: string;
    readonly text: string;
    readonly key: string;
  }): Effect.fn.Return<{ readonly comment: string; readonly created: boolean }, Failure>;
  /** Replaces the text of one of the agent's own posts. */
  edit(input: { readonly comment: string; readonly text: string }): Effect.fn.Return<void, Failure>;
  /**
   * Whether the agent answers this person at all, as the source says now; asked before the agent is. Answer and Work ask
   * it too, once for each account in the conversation, since what the agent reads of a comment depends on
   * whether its writer may ask (`steps/reading.ts`).
   */
  mayAsk(input: { readonly account: string }): Effect.fn.Return<boolean, Failure>;
  /** Whether this person's approval of a plan counts, as the source says now. */
  mayApprove(input: { readonly account: string }): Effect.fn.Return<boolean, Failure>;
}
