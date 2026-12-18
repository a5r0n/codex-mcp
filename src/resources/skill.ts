/**
 * The skill this server offers an agent that is about to drive Codex.
 *
 * The resource documents answer a question the agent already has; the skill is
 * listed with a description, so the agent finds it before the first call.
 */
import {
  memorySkillFiles,
  type SkillCatalog,
  SkillsExtension,
} from "@modelcontextprotocol/server/ext/skills";

const DRIVING_CODEX = `---
name: driving-codex
description: How to run OpenAI Codex sessions through the codex-mcp tools - start, wait without blocking, steer, answer approvals, continue. Use before the first codex call of a conversation, and when a Codex session is running.
---

# Driving Codex

## Start

Call \`codex\` with a self-contained prompt: the goal, the files in scope, what is
already ruled out, and how the result is checked. Codex sees none of your
conversation. The call returns a \`sessionId\` at once and the turn runs on.

Give each independent piece of work its own session; sessions run in parallel.
Sessions that write to the same files need separate worktrees.

## Wait

Make one call and go on working:

\`\`\`json
{ "action": "poll", "sessionId": "sess_...", "until": "turn_end" }
\`\`\`

- Told that the call became a background task? You are free. The answer is
  delivered to you; do not poll for it and do not sleep.
- The call held instead? Your client does not take tasks. It answers when the
  turn ends. If it comes back with status \`running\`, make the same call again.
- Reporting progress to someone who is waiting? Use \`waitMs: 300000\` without
  \`until\`, in a loop, and write \`progress.activity\` out after each round.

Cancelling the wait stops the watching, not Codex. To stop Codex, use
\`codex_session(action="interrupt")\`.

## Read the answer

- \`idle\`: the turn is done and \`result\` is the answer. Check the work itself
  before you report it as done.
- \`actions[]\` not empty: Codex is waiting for you. Answer each entry by its
  \`requestId\` with \`respond_permission\` or \`respond_user_input\`, then wait again.
  An unanswered approval is declined after \`approvalTimeoutMs\`.
- \`error\`: read \`result\`; \`codex_reply\` can carry on from there.

## Change course

- A correction while the turn runs: \`codex_session(action="steer", prompt=...)\`.
  Nothing is lost, and a wait that is already standing still covers the turn.
- The next step after the turn ended: \`codex_reply\` with the same \`sessionId\`.
  The thread keeps its context, so say only what is new.
- The wrong direction entirely: \`interrupt\`, then \`codex_reply\`.
- A session cut off by a restart is \`abandoned\`: \`codex_session(action="resume")\`.

Finished with a session for good? \`codex_session(action="cancel")\`.

More: \`codex-mcp:///delegation-guide\` for approval and sandbox presets,
\`codex-mcp:///gotchas\` for limits.
`;

/** Read once per process; every protocol instance serves the same catalog. */
export const skillCatalog: SkillCatalog = await SkillsExtension.load(
  memorySkillFiles({ "driving-codex/SKILL.md": DRIVING_CODEX }),
  { strict: true }
);
