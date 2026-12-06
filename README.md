# jive-agentic-workflow-comment-answering

The comment answering workflow, `commentAnswering`. A person leaves a comment on an element of a workflow's diagram in
the Jive app, and an agent answers it there, or replies with a plan and waits for the person's approval. It replaces
skill-sync's comment watch, which answers comments from a daemon on one machine: here the comment, its task and the
reply all live in the organization's own Convex server, and each step runs on the organization's workers.

This package is a library: its pipeline publishes it to npm, and an organization (`jive-abstract-organization`)
installs the workflow and names it as the answerer of its diagram comments (`comments: { answeredBy: "commentAnswering" }`).

## The path of one comment

```mermaid
sequenceDiagram
    participant P as Person (Jive app)
    participant O as Organization server
    participant W as commentAnswering (workflow)
    participant K as Worker
    participant A as Agent (AgentRunner)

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
    K->>W: take Post reply
    K->>O: commentReply(run, conversation, "🤖: …", key "reply:<comment>")
    O-->>P: the agent's reply
    K->>O: commentReact(run, comment, 👀, off)
    K->>W: complete Post reply: answered or planned
    P->>O: reply "yes", or 👍 on the plan
    O->>W: createTask({ comment, event: "comment" | "reaction" })
    K->>W: Decide: approves, ends at approvalReceived
```

## Steps

`workflows/comment-answering.bpmn` is the diagram; each element binds to an export of `src/index.ts`.

| Step | Kind | What it does | Ends |
| --- | --- | --- | --- |
| Decide | code | Reads the comment and its conversation, and applies the rules below | `forAgent`, `notForAgent` (end `ignored`), `approves` (end `approvalReceived`) |
| Mark seen | code | Puts the agent's 👀 on the comment | `seen` |
| Answer | agent | Drafts an answer, or a plan for any change, from the comment, its conversation and the graph of the version it is on, into `reply.json` | `drafted` |
| Check reply | code | The verifier: one JSON answer or plan, not empty, at most 7,980 characters, not starting with 🤖 or the plan heading, never tagging `@clanker`. Sends the draft back with why on `again`, a line the diagram caps at 2 travels (`jive:limit`), so the third failed draft ends `givenUp` | `ok`, `again`, `givenUp` (end `unanswered`) |
| Post reply | code | Posts `🤖: <answer>` or `🤖: **Plan**` and the plan once, under the key `reply:<comment>`, then takes 👀 off | `answered`, `planned` |

Each code and agent step except Check reply is tried three times, a minute apart, when its run fails (the server or
the agent's provider unreachable), then ends at `failed`.

## Alex's rules, from skill-sync's comment watch

- Every agent post starts with `🤖:`. A post that does is never for the agent, whoever wrote it, and neither is one
  that is exactly "...".
- Every person's comment on a workflow's diagram is for the agent, tagged or not, as in a Google Doc. `@clanker` in any
  capitals tags it, but not inside a longer name, a quoted line or code.
- A change waits for approval: the agent replies with its plan, starting `🤖: **Plan**`, and stops. A person approves it
  with a reply of "yes" (or "@clanker yes") or a 👍 on the plan.
- 👀 shows as soon as the agent takes a comment, and goes once its reply is posted. One that never goes says no answer came.
- Each reply is posted once: the server keeps one reply per conversation and key, so a run tried again posts nothing more.

## One writer for each piece of state

| State | Its one writer |
| --- | --- |
| A person's comments and reactions | That person, through the app's member functions |
| The agent's 👀 | Mark seen puts it on; Post reply takes it off |
| The agent's reply | Post reply |
| The draft (`reply.json`) | Answer |
| `replyKind` | Check reply |
| How often a task travelled `again` | The platform, on the task's flow |
| `posted` | Post reply |

## Not built yet

- **Carrying out an approved plan.** An approval ends at `approvalReceived`. What follows (posting "🤖: Plan is
  approved, working on it...", doing the work, and editing that post into "🤖: Done in" with a link) waits on two
  decisions of Alex's: which agent does the work, and where approvals are recorded.
- **Other sources.** Google Docs subtabs, GitHub pull requests and Confluence pages, each through a connector the
  organization binds, join as more values of `source`.

## Developing

`bun run compile` checks the diagram against the code and writes `src/generated/`. `bun run jive:cicd:audit` type-checks
and runs the tests: `src/rules.test.ts` covers the rules, and `src/workflow.test.ts` runs comments through the compiled
workflow on fakes of the services its steps declare (`src/testing/harness.ts`), with no server and no model.
