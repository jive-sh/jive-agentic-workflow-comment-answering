# jive-agentic-workflow-comment-answering

The comment answering workflow, `commentAnswering`. A person leaves a comment on an element of a workflow's diagram in
the Jive app, and an agent answers it there, or replies with a plan and waits for the person's approval. It replaces
skill-sync's comment watch, which answers comments from a daemon on one machine: here the comment, its task and the
reply all live in the organization's own Convex server, and each step runs on the organization's workers.

This package is a library: its pipeline publishes it to npm, and an organization (`jive-abstract-organization`)
installs the workflow and names it as the answerer of its diagram comments (`comments: { answeredBy: "commentAnswering" }`).
The organization lists the workflow's name from `jive-agentic-workflow-comment-answering/workflow-names`, a module that
imports nothing, in its `installed.ts`, which its `convex.config.ts` installs the workflow's component by. It imports the
definition from `jive-agentic-workflow-comment-answering/workflows` in its `installedWorkflows.ts`.

It runs on `@jive-sh/workflow-platform` 8.8.0 and later in 8 (`^8.8.0`), since Acknowledge claims the plan's key
(`Tasks.claimKey`, 8.8.0); CI tests it on 8.8.0. An organization still on 7.3.0 keeps the version on npm it has, 0.9.4.

The ten-step definition also answers comments on the pull requests of one repository, through the git-host provider
([Comments on pull requests](#comments-on-pull-requests)), and in one document, through the document provider
([Comments in documents](#comments-in-documents)).

## Upgrading from 0.11.0

It needs `jive-resource-provider-git-host` 0.17.0, which has the pull request conversation functions, and
`jive-resource-provider-document` 0.2.0, which has a document's comments. Its diagram is compiled by
`jive-abstract-agentic-workflow` 0.17.0, which allows several start events. A task stored by 0.11.0 goes on where it
is: its `source`, `"workflow-diagram"`, still reads as the diagram's.

| 0.11.0 | Now |
| --- | --- |
| `source` is the literal `"workflow-diagram"` | `source` names the comment source: `"workflow-diagram"`, `"repository"` for a pull request, or `"document"` for a document |
| The ten-step definition declares the writers and the style judge | It also declares `repository` (`git-host`, `repository`, `read` and `comment`) and `document` (`document`, `document`, `read` and `comment`); `withSources` keeps only those the organization binds |
| One start event, `task`, with the source `workflow-diagram`, `comment reaction` | One per source: `task` is unchanged, and the organization's server still starts diagram comments' tasks there; `pullRequestComment` has `repository`, `pull_request.comment.created pull_request.comment.reacted`; `documentComment` has `document`, `document.comment` |
| The nine-step definition copies the start event's source and each step's effects from the diagram | It keeps the diagram comments' source itself and leaves out the effects on the resources the diagram declares, so its graph is 0.11.0's |

## Comments on pull requests

An organization that answers pull request comments installs the ten-step definition with the source `repository`
([Choosing the sources](#choosing-the-sources)), binds `repository` to one of its repositories on a git-host connection,
and attaches this package's mapper to the pull request start event, so the git host's events become tasks:

```ts
import { withEventMapper } from "@jive-sh/workflow-platform"
import { PULL_REQUEST_EVENT, pullRequestCommentFields, withSources } from "jive-agentic-workflow-comment-answering"
import { commentAnswering } from "jive-agentic-workflow-comment-answering/workflows"

export const workflows = [withEventMapper(withSources(commentAnswering, ["repository"]), PULL_REQUEST_EVENT, pullRequestCommentFields)]
```

- A new conversation comment (`pull_request.comment.created`) makes a task with `event: "comment"`; a 👍
  (`pull_request.comment.reacted` with `+1`) one with `event: "reaction"`; any other reaction none. The comment's id is
  `<repository>#<pull request number>/<the host's comment id>`.
- The agent answers, and takes approvals from, only accounts the host says may push to the repository
  (`accountPermission` answers `write` or `administer`), asked in Decide before any agent is. A tag by anyone else ends
  `ignored`, with nothing posted. Only a comment that tags `@clanker` is for the agent, and only a 👍 approves a plan: a
  reply of "yes", tagged or not, approves nothing.
- On a public pull request anyone can comment, so what the agent reads depends on who wrote it. Answer reads every
  comment, each under a line the workflow writes with whose it is and with every line of its words quoted, so no comment
  can write a line that reads as the workflow's. Words by an account that may not push, and the pull request's title
  and description, whose writer the git host doesn't name, are marked only to read, never to follow: the agent can answer a
  question about them, and any change it proposes is still a plan a person approves. Work, which changes files with
  nobody reading in between, reads only the plan, the agent's own posts and the comments of accounts that may push, and
  is told that more was left out, never what it says. Each account's permission is asked once per step, however many
  comments it wrote.
- A plan that was edited after the agent posted it, which on a git host its author's account and anyone who may push can
  do, is carried out by no one: the host tells when a comment last changed, not who changed it or when a 👍 was given.
  Acknowledge finds it before the work starts, and Work finds it before the agent is asked; either way the
  acknowledgement says "🤖: I couldn't carry out the plan: it was edited after I posted it, so nobody approved what it says
  now." and the task ends `workStopped`. Edited between two passes of Work, after the first may have changed files,
  it says "🤖: I stopped carrying out the plan: it was edited while I was working on it. Some of it may already be
  done." instead.
- A diagram comment on a proposal (`pull/<number>` or a branch) gets that version's graph, which a pull request anyone
  opened may hold, so the graph and the key of the element the comment is on are read as a stranger's words too: marked
  in Answer, and left out of Work. Comments on the installed version read as before.
- This keeps out only the words of people who may not ask: the words of people who may, and the repository's own files,
  can still mislead the agent.
- Every read and write goes through the git-host provider's repository functions, on the bound repository only: a task
  whose comment id names another repository ends `ignored` before anything is read.
- The agent's posts are the connection's own comments that carry a reply key. 👀 by the connection's account is the
  agent's seen mark; every other reaction is a person's.
- When the approved work fails, the acknowledgement says only that it failed, how many times, and which task has the
  details, never the error: a pull request can be public, and no filter catches every secret. Only diagram comments,
  which only the organization's members read, show the first line of the error.
- A webhook delivered twice is one task, since the git host's event id names the comment. A reply is posted once per
  key even so: the connector looks for the connection's own comment with that key first. A git host has no atomic
  post-once, so which approval takes a plan up never rests on the post: of two 👍 on one plan taken up at the same
  moment, the one whose task claims the plan's key first posts the acknowledgement and carries the plan out, and the
  other ends `alreadyApproved`, posting nothing.

## Comments in documents

An organization that answers a document's comments installs the ten-step definition with the source `document`, binds
`document` to one of its documents on a connection that implements the document provider, and attaches this package's
mapper to the document start event:

```ts
import { withEventMapper } from "@jive-sh/workflow-platform"
import { DOCUMENT_EVENT, documentCommentFields, withSources } from "jive-agentic-workflow-comment-answering"
import { commentAnswering } from "jive-agentic-workflow-comment-answering/workflows"

export const workflows = [withEventMapper(withSources(commentAnswering, ["document"]), DOCUMENT_EVENT, documentCommentFields)]
```

- A new comment or reply (`document.comment`) makes a task with `event: "comment"`. A comment's id is
  `<document>/<the host's comment id>`, which is also its conversation's, and a reply's
  `<document>/<comment id>/<the host's reply id>`.
- Every person's comment is for the agent, with no tag. A person's reply of "yes" approves the agent's plan when the plan
  is the newest of the agent's posts before it, in the same conversation. A document has no reactions, so nothing else
  approves.
- Everyone who can comment may ask and approve, so Answer and Work read every comment and the document's text as they
  do on a diagram. Whether that stays the rule is open; a narrower one changes only `mayAskOrApprove` in
  `src/sources/document.ts`, and then Answer and Work read the comments of anyone else as they do on a pull request.
- A plan the connected person edited after the agent posted it, which only they can do, is carried out by no one, as on
  a pull request: the provider tells when each post last changed.
- The agent's posts are the ones posted under a reply key, which the provider reads only from the connected account's
  own posts. The connected account may be a person's own, and what that person types is then theirs and answered: the
  event's `byConnection` and the post's author are never read as the agent's.
- When the approved work fails, the acknowledgement says only that it failed, how many times, and which task has the
  details, never the error, as on a pull request: people outside the organization may read a document.
- The Google connector's `replyToComment` says itself that two calls with one key can both post, as Drive has no
  conditional write, so which approval takes a plan up never rests on the post: of two people's "yes" to one plan at
  the same moment, the one whose task claims the plan's key first posts the acknowledgement and carries the plan out,
  and the other ends `alreadyApproved`, posting nothing.
- The seen mark is a reply of exactly `...` under the key `seen:<comment>`, which Mark seen posts once and Post reply
  removes by that key, so removing it again changes nothing. The steps never read the agent's seen marks as part of the
  conversation, so a "yes" given while one shows still follows the plan; a person's own reply of `...` stays in it.
- Every read and write reaches the bound document only, with `read` and `comment`, never `write`: a task whose comment
  id names another document ends `ignored` before anything is read. A comment that is resolved or deleted by the time
  Decide reads it ends `ignored`, with nothing posted. One resolved or deleted later, while the agent drafts, fails the
  step that reads it, which is tried again and ends `failed`, with nothing posted. A reply of "yes" given while resolving
  the comment approves nothing, for the same reason.

## Upgrading to 0.9.0

It needs `@jive-sh/workflow-platform` 5. Both definitions keep their graph and their version, and a task stored by an
earlier version goes on where it is. Three things differ for who reads a definition in code:

| 0.8.0 | 0.9.0 |
| --- | --- |
| `commentAnswering.review`, `withoutStyleJudge(…).review` | `maybeReview`, an Option |
| a step of `runnableSteps`: `retries`, `modelGroup`, `activity` | `maybeRetries`, `maybeModelGroup`, `maybeActivity`, each an Option |
| `withoutStyleJudge(…).runnableSteps` are the very steps of 0.4.0 | steps of version 5 that run the code of 0.4.0 |

## Choosing the sources

Diagram comments are always answered. `withSources(definition, sources)` keeps, of the other sources, only those named:
`"repository"` for pull requests and `"document"` for a document; any other name is a type error. Everything of a source
it leaves out is gone from the definition: its declared resource, its start event, line and mapper, the steps' effects
on it and their grant of it. The platform starts no task of a workflow with a declared resource left unbound, so an
organization names only the sources it binds. With none, the ten-step definition declares only its models, and the
nine-step definition, which reads diagram comments only, is unchanged. A task of a source left out that is still stored
fails at Decide, saying that the workflow is installed without that source, and writes nothing.

```ts
import { withSources, withoutStyleJudge } from "jive-agentic-workflow-comment-answering"
import { commentAnswering } from "jive-agentic-workflow-comment-answering/workflows"

export const tenSteps = withSources(commentAnswering, [])
export const nineSteps = withSources(withoutStyleJudge(commentAnswering.graph), [])
```

## Choosing a definition

The existing organization installs the nine-step definition. A verified draft goes straight to posting.
It uses the original 0.4.0 worker, prompts, grants, retry limits and package identity, except that Decide, Acknowledge
and Check work run today's code on its tasks: the approval rule below, one acknowledgement per plan when approvals
overlap, and a link with a host. Its graph and stored tasks are unchanged, so when Work fails three times its task still
ends at `failed` and the acknowledgement keeps saying "working on it". Its Acknowledge keeps 0.4.0's grants, which read
this workflow's tasks and write none, and the platform refuses a claim of a key to such a step, so it alone still finds
other approvals by searching for them (`src/steps/acknowledge-by-search.ts`): the task whose post made the
acknowledgement takes the plan up; one that finds it posted and recorded by another task ends `alreadyApproved`; one
that finds another approval still in or in front of Acknowledge fails and is tried again a minute later. In the rare
case that a run whose report was lost overlaps another approval of the same plan, both can use up their tries and end
`failed`, leaving "working on it": refusing is safer than doing the work twice. It has no model groups or classifier calls. The current diagram supplies the display text and identifies comments and reactions as inputs.

```ts
import { withoutStyleJudge } from "jive-agentic-workflow-comment-answering"
import { commentAnswering } from "jive-agentic-workflow-comment-answering/workflows"

export const workflows = [withoutStyleJudge(commentAnswering.graph)]
```

The ten-step `commentAnswering` export adds a style check before posting. It declares the following
resources, besides those of the sources `withSources` keeps. An installer must bind each resource to a connector with the
listed permission before installing the full definition.

| Group | Resources in priority order | Model | Provider and type | Permission |
| --- | --- | --- | --- | --- |
| `drafting` | `writer1`, `writer2`, `writer3` | `claude-opus-5-5` | `agentic/generative-inference` | `generate` |
| `drafting` | `writer4` | `gpt-6.2-sol` | `agentic/generative-inference` | `generate` |
| `checking` | `styleJudge` | `jev-latest` | `classifier/classifier` | `classify` |

Comment answering › Draft a reply and Comment answering › Carry out the plan use the first available writer
in that order. Comment answering › Check style uses only the selected classifier. If none of a step's choices
is available, its task waits. The diagram lists required models even before binding. A model name alone
does not identify an account or show which model ran a previous task.

The following diagram and step table describe the ten-step definition.

## The path of one comment

```mermaid
sequenceDiagram
    participant P as Person (Jive app)
    participant O as Organization server
    participant W as commentAnswering (workflow)
    participant K as Worker
    participant A as Agent (AgentRunner)
    participant J as Classifier (Jev, through the organization's TypeSafe connector)

    P->>O: workflowComments:add(workflow, version, element, text)
    O->>O: store the comment
    O->>W: createTask({ source, comment, event: "comment" }), same transaction
    K->>W: take Decide
    K->>O: commentGet(run, comment)
    O-->>K: the comment, its conversation, place and graph
    K->>W: complete Decide: forAgent
    K->>W: take Mark seen
    K->>O: commentReact(run, comment, 👀, on)
    O-->>P: 👀 on the comment
    K->>W: take Answer
    K->>O: commentGet(run, comment)
    K->>A: run(instructions, graph, conversation)
    A-->>K: {"kind": "answer" | "plan", "text"}
    K->>W: complete Answer: drafted, reply.json
    K->>W: take Check reply
    alt the draft is not fit to post (the line again is capped at 2 travels)
        K->>W: complete Check reply: again, with why
        Note over W,K: back to Answer, which reads why from the task's notes
    end
    K->>W: complete Check reply: ok
    K->>W: take Check style
    K->>O: resourceCall(run, styleJudge, classifiers.classify, { state: { reply }, questions })
    O->>J: classify, as the connector bound to styleJudge
    J-->>K: the option chosen for each question
    alt the draft misses the style guide (the line again is capped at 2 travels)
        K->>W: complete Check style: again, with a reason per failure
        Note over W,K: back to Answer, which reads why from the task's notes
    end
    K->>W: complete Check style: ok
    K->>W: take Post reply
    K->>O: commentReply(run, conversation, "🤖: …", key "reply:<comment>")
    O-->>P: the agent's reply
    K->>O: commentReact(run, comment, 👀, off)
    K->>W: complete Post reply: answered or planned
    P->>O: reply "yes", or 👍 on the plan
    O->>W: createTask({ comment, event: "comment" | "reaction" })
    K->>W: take Decide: approves, records the plan
    K->>O: claimKey(run, "ack:<plan>")
    O->>W: claimKey: held, or held by the task that claimed it first, same transaction
    K->>O: commentReply(run, conversation, "🤖: Plan is approved, working on it...", key "ack:<plan>")
    O-->>P: the acknowledgement
    K->>W: complete Acknowledge: acknowledged
    K->>A: run(the plan, working tools)
    A-->>K: {"summary", "link"}
    K->>W: complete Work: worked, work.json
    alt the report is not fit (the line again is capped at 2 travels)
        K->>W: complete Check work: again, with why
    end
    K->>W: complete Check work: ok
    K->>O: commentEdit(run, acknowledgement, "🤖: Done in <link>" and what was done)
    O-->>P: the acknowledgement, now "Done in"
    K->>W: complete Report outcome: done
```

## Steps

`workflows/comment-answering.bpmn` is the diagram; each element binds to an export of `src/index.ts`.

| Step | Kind | What it does | Ends |
| --- | --- | --- | --- |
| Decide | code | Reads the comment and its conversation from its source (`src/sources/index.ts`), applies the rules below with that source's rules, and asks the source whether each approver may approve | `forAgent`, `notForAgent` (end `ignored`), `approves`, recording the plan |
| Mark seen | code | Puts the agent's seen mark on the comment: 👀, or a reply of `...` in a document | `seen` |
| Answer | agent | Drafts an answer, or a plan for any change, from the comment, its conversation and what it is on (the graph of the version, the pull request's description, or the document's text the comment is on), with what anyone who may not ask wrote marked only to read, into `reply.json` | `drafted` |
| Check reply | code | The verifier: one JSON answer or plan, not empty, at most 7,980 characters, not starting with 🤖 or the plan heading, never tagging `@clanker`. Sends the draft back with why on `again`, a line the diagram caps at 2 travels (`jive:limit`), so the third failed draft ends `givenUp` | `ok`, `again`, `givenUp` (end `unanswered`) |
| Check style | decision | Checks sentence counts in code and asks Jev whether each part is needed, reads plainly and links what it names, and whether the whole reply could be shorter (`src/style-questions.ts`). Returns a reason per failure. The third failed draft ends `givenUp`. | `ok`, `again`, `givenUp` (end `unanswered`) |
| Post reply | code | Posts `🤖: <answer>` or `🤖: **Plan**` and the plan once, under the key `reply:<comment>`, then takes the seen mark off | `answered`, `planned` |
| Acknowledge | code | Claims the plan's key `ack:<plan>` for its task (`Tasks.claimKey`), which the platform gives to the first approval that asks, in one transaction. The task that holds it posts "🤖: Plan is approved, working on it..." once, under the same key, and takes the plan up; a run of it tried again, after its report was lost, still holds the key and goes on. Every other approval posts nothing: while the holder is still in Acknowledge, or waits in front of it, the run fails and is tried again a minute later, since the holder may still fail without having said so; once the holder has moved on, it ends `alreadyApproved`. When Acknowledge's runs fail three times, the task ends `notAcknowledged`, which only Acknowledge reaches, so the work never started; the person approves the plan again, and that approval takes the key over, finds the acknowledgement if one was posted, and carries the plan out. A holder that ended anywhere else keeps the key, `failed` included, which Report outcome also reaches after Work: a plan is never carried out twice. An acknowledgement that was there before the claim and already says "Done in" or "I couldn't carry out the plan" was left by work done before the plan had a claim, under an earlier version or before the tasks were imported, so the approval ends `alreadyApproved` and runs nothing; one that still says "working on it" goes on. A plan still being worked on at the moment an organization switches definitions or imports its tasks can be taken up again, so switch or import when none is open. A plan edited since it was posted is taken up by no one: the holder posts that it was edited instead of "working on it", and the task goes on to Report outcome | `acknowledged`, `alreadyApproved`, `planEdited` (to Report outcome), `notAcknowledged` |
| Work | agent | Carries out exactly the approved plan in its working folder and reports what it did and a link where a person sees it, into `work.json`. It reads the plan, the agent's posts and the comments of people who may ask, and what the conversation is on only where its source says such people wrote it. A plan edited since it was posted ends `planEdited` before the agent is asked. When its runs fail three times, the task goes on to Report outcome | `worked`, `planEdited`, `failed` (each to Report outcome) |
| Check work | code | The verifier of the report: one JSON object, a summary that isn't empty or too long and doesn't tag `@clanker`, and one https link with a host of at least two names (such as `github.com`) and no account in it. Sends it back with why on `again`, capped at 2 travels, so the third failed report ends `givenUp` | `ok`, `again`, `givenUp` |
| Report outcome | code | Edits the acknowledgement into "🤖: Done in <link>" and what was done, or into "🤖: I couldn't carry out the plan:" and why: after Check work's `givenUp`, its reasons; after Work failed three times, "the work failed 3 times in a row; the last time:" and the first line of the last error, with local paths, secrets and the tag taken out, cut to 300 characters, on a diagram comment only; on a pull request or in a document, "the work failed 3 times in a row;" and the task that has the details, never the error. For a plan Acknowledge or Work found edited, "it was edited after I posted it, so nobody approved what it says now.", or, found between two passes of Work, "🤖: I stopped carrying out the plan: it was edited while I was working on it. Some of it may already be done." With no such error stored, it says the work failed and names the task, and gives no reason. Run again, it edits the same post with the same words | `done`, `stopped` (end `workStopped`) |

All steps except Check reply and Check work allow three attempts a minute apart when a run fails, then end at
`failed`, except Work, whose third failed run goes on to Report outcome, and Acknowledge, which ends `notAcknowledged`. The revision loops have separate limits. The BPMN start event names the input queue. Each outcome's
`name` is its stable ID and its `jive:guard` names the outgoing queue, including when two outcomes converge.

## The rules for replies, from skill-sync's comment watch

- Every agent post starts with `🤖:`. A post that does is never for the agent, whoever wrote it, and neither is one
  that is exactly "...".
- Every person's comment on a workflow's diagram or in a document is for the agent, tagged or not. On a pull request,
  only a comment that tags `@clanker`, from an account that may push to the repository, is. `@clanker` in any
  capitals tags it, but not inside a longer name, a quoted line or code.
- A change waits for approval: the agent replies with its plan, starting `🤖: **Plan**`, and stops. A comment or
  reaction approves a plan only when the plan is the agent's and no newer plan of the agent's follows it in the
  conversation, and either a person has a 👍 (any skin tone) on that plan itself, or a person's reply, whose newest
  earlier agent post is that plan, is exactly "yes" in any capitals, optionally after `@clanker` and a space and
  before `.` or `!`. In a document only the "yes" approves, as a document has no reactions; on a pull request only the
  👍 approves, and only from an account that may push to the repository. A longer name such as `@clankeryes`, a
  quote, code, "not approved" or any other word approves nothing. The approval is recorded in the conversation itself:
  the agent posts "🤖: Plan is approved, working on it..." once per plan, and edits it into "🤖: Done in" and a link
  when the work is done. Any approval of a plan already taken up, a 👍 given again or the same approval delivered
  twice, ends `alreadyApproved` and changes nothing.
- The seen mark (👀, or a reply of "..." in a document) shows as soon as the agent takes a comment, and goes once its
  reply is posted. One that never goes says no answer came.
- Each reply is posted once: the source keeps one reply per conversation and key (the organization's server for a
  diagram, the connection's own keyed comment on a git host or in a document), so a run tried again posts nothing more.

## One writer for each piece of state

| State | Its one writer |
| --- | --- |
| A person's comments and reactions | That person, through the app's member functions |
| The agent's seen mark | Mark seen puts it on; Post reply takes it off |
| The agent's reply | Post reply |
| The draft (`reply.json`) | Answer |
| `replyKind` | Check reply |
| How often a task travelled `again` | The platform, on the task's flow |
| `posted` | Post reply |
| `plan` | Decide |
| The acknowledgement post and `acknowledgement` | Acknowledge posts it; Report outcome is the only one that edits it |
| The claim of a plan's key `ack:<plan>` | Acknowledge, through the platform (`Tasks.claimKey`), which keeps it while the task exists |
| The work report (`work.json`) | Work |
| `workResult`, `workProblems` | Check work |

## Not built yet

- **Where Work runs.** Work runs the agent through the organization's `AgentRunner` in the working folder of the
  worker that takes it (`WORK_FOLDER`, "."). Which worker that is, what it holds there (a checkout of the repository
  the plan changes), and how the result becomes a proposal people see wait on two decisions: where the
  agent runs, and how a step reaches a connector. Until a worker with an agent takes the workflow's steps, its tasks
  wait at Decide.
- **Pull request comments arriving.** The git-host connector has to emit `pull_request.comment.created` from the host's
  webhook and `pull_request.comment.reacted` from `events.poll` (GitHub sends no webhook for a reaction), and the
  organization has to route both to `deliverResourceEvent` and poll connections on a timer of its own. Until then a
  pull request's comments make no task.
- **Document comments arriving.** A connector that implements the document provider has to emit `document.comment`
  from `events.poll`, since a document host sends no notifications, and the organization has to poll its connections on
  a timer of its own and route each event to `deliverResourceEvent`. Until then a document's comments make no task.

## Developing

`bun run compile` checks the diagram against the code and writes `src/generated/`. Before compilation,
`scripts/prepare-legacy.ts` copies the pinned 0.4.0 source and redirects only its platform imports to
`workflow-platform-v1` (1.18.1). This keeps the original definition on its compatible platform, whichever version the
organization has. `src/original-steps.ts` hands those steps to a worker of today: the same code, end states, grants and
retries, with the services the worker gives under the names 0.4.0 calls them by. A worker refuses them without it.
Decide, Acknowledge and Check work keep 0.4.0's end states, grants and retries but run today's code on 0.4.0's tasks,
whose fields both versions store alike, null while empty; Acknowledge's is the search above, not the claim. A task
that Acknowledge finds in a manual-entry queue, where a task moved to a step by hand waits (platform 7.3.0), reaches it
as on the line `manual:<step>`, since version 1 has no such place.
`src/without-style-judge.test.ts` runs all nine under that worker.

CI runs `bun run jive:cicd:build` before `bun run jive:cicd:audit`, which needs the built package. The audit
type-checks the package and scripts, lints them, checks their format, runs both workflows with simulated services, and
loads the built package's root, `/workflow-names` and `/workflows` exports in the same combination the organization
uses. Tests make no model calls.

A task can wait at any step while an organization installs a new version. A field no step has set yet is stored as
`null`, or has no key before the first step writes, and is `Option.none()` to a step. The
[stored task tests](src/stored-tasks.test.ts) pin what each step reads and writes as the JSON 0.7.1 stored.
