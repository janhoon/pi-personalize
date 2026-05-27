# pi-personalize

Always-on Pi package for lightweight self-improvement through two global Markdown files:

- `~/.pi/agent/USER.md` — durable facts and preferences about the human user.
- `~/.pi/agent/SOUL.md` — durable operating doctrine for the Pi assistant.

The package does **not** bootstrap these files on startup. They are created only after an approved write.

## Install

Install from GitHub:

```bash
pi install git:github.com/janhoon/pi-personalize
```

Try it for one Pi run without installing:

```bash
pi -e git:github.com/janhoon/pi-personalize
```

For local development from a checkout:

```bash
pi install /home/janhoon/projects/pi-personalize
```

## Behavior

The extension loads `USER.md` and `SOUL.md` once at session start, resume, or `/reload`, then injects their full contents into the system prompt for that active runtime. It does not re-read the files on every turn.

If a user gives an explicit durable signal, Pi should create a pending proposal instead of writing immediately:

- “Always be concise.” → propose adding a `SOUL.md` behavioral rule.
- “I prefer Vue over React.” → propose adding a `USER.md` preference.

The user must approve, reject, or revise the proposal in natural language. There is no modal confirmation UI.

Approved writes affect future guidance after `/reload` or a new/resumed session.

## Files

Recommended shape:

```md
# USER.md

## Preferences
- Prefers Vue over React.
```

```md
# SOUL.md

## Behavioral Rules
- Be concise by default.
```

Normal approved updates are small patches that preserve hand-written formatting. Whole-file rewrites are reserved for reconciliation.

## Commands

```txt
/self-improve
/self-improve list
/self-improve list all
/self-improve reconcile
```

- `/self-improve` shows status/help.
- `/self-improve list` shows pending proposals.
- `/self-improve list all` includes resolved proposals in the current session branch.
- `/self-improve reconcile` asks the agent to semantically clean up duplicates, contradictions, stale rules, vague bullets, and over-specific rules, then propose whole-file rewrites for approval.

## Tools registered for the agent

- `propose_self_improvement` — creates a pending proposal. Does not write files.
- `apply_self_improvement` — applies an approved pending proposal after later user approval evidence.
- `resolve_self_improvement_proposal` — rejects, cancels, or supersedes a proposal.
- `list_self_improvement_proposals` — lists proposal state for the current session branch.

Pending proposals are stored in Pi session custom entries, so they are branch-aware and session-local.

## Safety and privacy

`USER.md` and `SOUL.md` are injected into model context, so their contents are sent to the selected model provider. The extension refuses obvious secrets such as API keys, tokens, passwords, private keys, and credential assignments.

Hardcoded package safety rules override `SOUL.md` if they conflict:

- Inferred self-improvement writes always require proposal + later user approval.
- Weak inference should not create proposals.
- Direct file edits are still allowed when the user explicitly asks to edit `USER.md` or `SOUL.md`.

## Development

Run tests:

```bash
npm test
```
