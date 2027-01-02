import type { BoundResource, Resources } from "@jive-sh/workflow-platform";
import { Array, Effect, Option, pipe } from "effect";
import { gitHostClient, type CommentReaction, type PullRequestComment } from "jive-resource-provider-git-host";
import { AGENT } from "../rules";
import { CommentElsewhere, CommentSourceFailed, type ICommentSource, type SourceAuthor, type SourceComment } from "./comment-source";

/**
 * The name a task gives this source: the git-host repository the workflow declares, whose pull requests' conversations
 * the agent answers. The organization binds it to one repository.
 */
export const PULL_REQUEST_SOURCE = "repository";

/** Each reaction a git host has, as the emoji the rules read. */
const EMOJI: Readonly<Record<CommentReaction, string>> = {
  "+1": "👍",
  "-1": "👎",
  laugh: "😄",
  confused: "😕",
  heart: "❤️",
  hooray: "🎉",
  rocket: "🚀",
  eyes: "👀",
};

/** Who a person whose account the host no longer has is, to the rules and the agent. */
const GONE = "an account the host no longer has";

const AGENT_AUTHOR: SourceAuthor = { kind: "agent", agent: AGENT };

/** A pull request of a repository, by the repository's id and its number. */
interface PullRequestAt {
  readonly repository: string;
  readonly number: number;
}

/** A pull request's conversation id: `<repository>#<number>`. Pure. */
export const conversationRef = (at: PullRequestAt): string => `${at.repository.toLowerCase()}#${at.number}`;

/** A pull request comment's id, as tasks hold it: `<repository>#<number>/<the host's comment id>`. Pure. */
export const commentRef = (at: PullRequestAt & { readonly comment: string }): string => `${conversationRef(at)}/${at.comment}`;

const REF = /^([^#\s]+)#([1-9][0-9]{0,9})(?:\/([0-9A-Za-z_-]+))?$/;

/** A conversation or comment id this source wrote, read back; none for any other text. Pure. */
export const parseRef = (ref: string): Option.Option<PullRequestAt & { readonly maybeComment: Option.Option<string> }> =>
  Option.flatMap(Option.fromNullOr(REF.exec(ref)), (match) =>
    Option.map(Option.all({ repository: Array.get(match, 1), number: Array.get(match, 2) }), (at) => ({
      repository: at.repository,
      number: Number(at.number),
      maybeComment: Option.fromUndefinedOr(match[3]),
    })),
  );

/**
 * The conversations of the pull requests of the one repository the workflow's `repository` resource is bound to, through
 * the git-host provider. The agent answers and takes approvals only from accounts that may push to the repository; of
 * theirs, only a comment that tags `@clanker` is for the agent, and only a 👍 approves a plan. The agent's posts are the connection's own that carry a reply key; a 👀 by
 * the connection's account is the agent's seen mark, and every other reaction a person's. An id of another repository is
 * no comment of this workflow's, whatever its text says.
 */
export const pullRequestSource = (input: { readonly calls: Resources.IResources; readonly bound: BoundResource }): ICommentSource<CommentSourceFailed> => {
  const repository = gitHostClient(input.calls, PULL_REQUEST_SOURCE);
  const failed = (call: string) => Effect.mapError((cause: unknown) => new CommentSourceFailed({ call, cause }));
  /** The pull request an id names, only on the bound repository. */
  const located = (ref: string) =>
    pipe(
      parseRef(ref),
      Option.filter((at) => at.repository === input.bound.instance.toLowerCase()),
      Effect.fromOption,
      Effect.mapError(() => new CommentElsewhere({ comment: ref, why: `it is not on a pull request of ${input.bound.instance}` })),
    );
  const commentOf = (ref: string) =>
    Effect.flatMap(located(ref), (at) =>
      pipe(
        at.maybeComment,
        Effect.fromOption,
        Effect.map((comment) => ({ ...at, comment })),
        Effect.mapError(() => new CommentElsewhere({ comment: ref, why: "it names a pull request, not a comment" })),
      ),
    );
  /** Whether the host says the account may push to the bound repository now: the only accounts the agent answers and takes approvals from. */
  const mayPush = function* ({ account }: { readonly account: string }): Effect.fn.Return<boolean, CommentSourceFailed> {
    if (account === GONE) return false;
    const answer = yield* pipe(
      Effect.gen(() => repository.accountPermission(account)),
      failed("accountPermission"),
    );
    if (answer.status !== "found") return yield* Effect.fail(new CommentSourceFailed({ call: "accountPermission", cause: answer }));
    return answer.role === "write" || answer.role === "administer";
  };
  return {
    rules: { needsTag: true, approvesByYes: false, approvesByThumbsUp: true },
    showsErrors: false,
    words: {
      on: "a pull request",
      orientation: "Every comment is in the pull request's one conversation, and reaches you only when it tags you.",
      given: "the pull request",
      naming: "",
      approval: "A person who may push to the repository approves it by reacting 👍 to it.",
    },
    *read({ comment }) {
      const at = yield* commentOf(comment);
      const answer = yield* pipe(
        Effect.gen(() => repository.pullRequestConversation(at.number)),
        failed("pullRequestConversation"),
      );
      if (answer.status === "missing") return yield* Effect.fail(new CommentElsewhere({ comment, why: `the pull request #${at.number} is gone` }));
      if (answer.status === "refused") return yield* Effect.fail(new CommentSourceFailed({ call: "pullRequestConversation", cause: answer.reason }));
      const { login } = answer.account;
      const person = (maybeLogin: Option.Option<string>): SourceAuthor => ({ kind: "person", account: Option.getOrElse(maybeLogin, () => GONE) });
      // The agent only ever gives 👀, so the connection's other reactions are its person's, on a connection that is one.
      const reactor = (given: { readonly reaction: CommentReaction; readonly maybeBy: Option.Option<string> }): SourceAuthor =>
        given.reaction === "eyes" && Option.contains(given.maybeBy, login) ? AGENT_AUTHOR : person(given.maybeBy);
      const asSource = (one: PullRequestComment): SourceComment => ({
        id: commentRef({ ...at, comment: one.id }),
        author: one.byConnection && Option.isSome(one.maybeKey) ? AGENT_AUTHOR : person(one.maybeAuthor),
        text: one.body,
        edited: one.updatedAt > one.createdAt,
        reactions: one.reactions.map((reaction) => ({ emoji: EMOJI[reaction.reaction], by: reactor(reaction) })),
      });
      const comments = answer.comments.map(asSource);
      const found = yield* Effect.fromOption(
        Array.findFirst(comments, (one) => one.id === comment),
        () => new CommentElsewhere({ comment, why: `the pull request #${at.number} has no comment ${at.comment}` }),
      );
      const { pullRequest } = answer;
      return {
        place: {
          // Whoever opened the pull request wrote its title and description, so only the host's own words name it.
          description: `the pull request #${pullRequest.number} (${pullRequest.state}) of the repository ${input.bound.instance}`,
          link: pullRequest.url,
          context: {
            text: `The pull request's title:\n${pullRequest.title}\n\nThe pull request's description:\n${Option.getOrElse(pullRequest.maybeBody, () => "(none)")}`,
            name: "the pull request's title and description",
            byOwners: false,
          },
        },
        conversation: conversationRef(at),
        comment: found,
        comments,
      };
    },
    *markSeen({ comment, on }) {
      const at = yield* pipe(commentOf(comment), failed("reactToPullRequestComment"));
      const answer = yield* pipe(
        Effect.gen(() => repository.reactToPullRequestComment({ comment: at.comment, reaction: "eyes", on })),
        failed("reactToPullRequestComment"),
      );
      if (answer.status !== "reacted") return yield* Effect.fail(new CommentSourceFailed({ call: "reactToPullRequestComment", cause: answer }));
    },
    *reply({ conversation, text, key }) {
      const at = yield* pipe(located(conversation), failed("replyToPullRequest"));
      const answer = yield* pipe(
        Effect.gen(() => repository.replyToPullRequest({ number: at.number, key, body: text })),
        failed("replyToPullRequest"),
      );
      if (answer.status === "missing" || answer.status === "refused")
        return yield* Effect.fail(new CommentSourceFailed({ call: "replyToPullRequest", cause: answer }));
      return { comment: commentRef({ ...at, comment: answer.comment }), created: answer.status === "posted" };
    },
    *edit({ comment, text }) {
      const at = yield* pipe(commentOf(comment), failed("editPullRequestComment"));
      const answer = yield* pipe(
        Effect.gen(() => repository.editPullRequestComment({ comment: at.comment, body: text })),
        failed("editPullRequestComment"),
      );
      if (answer.status !== "edited") return yield* Effect.fail(new CommentSourceFailed({ call: "editPullRequestComment", cause: answer }));
    },
    mayAsk: mayPush,
    mayApprove: mayPush,
  };
};
