# Rio

A small coding agent harness built with TypeScript and Bun, inspired by Pi. Built to learn how provider streaming, agent loops, tools, and conversation history fit together.

Rio is a work in progress, with the terminal agent as the current focus.

## What works

- Streaming responses in a terminal UI built with React and Ink.
- Tools for reading, writing, editing, searching, listing files, and running Bash commands.
- Escape or Ctrl+C to cancel a run, including an active Bash command.
- JSONL sessions grouped by working directory, with save and resume support.
- `@` file and directory selection: small text files are attached, large files remain references, and directories include a limited listing.
- Multiline input with Ctrl+J and cursor navigation with arrow keys.

## Run locally

Install Bun, then install the workspace dependencies from the repository root:

```bash
bun install
```

Create `packages/ai/.env` with your provider key. The TUI currently starts new sessions using Groq:

```dotenv
GROQ_API=your_api_key
```

Start Rio from the repository root:

```bash
bun --env-file=packages/ai/.env packages/tui/source/cli.tsx
```

Tools operate in the directory where you launch Rio. Use absolute script and env-file paths when launching from another project.

## Sessions and controls

Add these flags to the launch command:

- `--continue`: resume the latest session for the current directory.
- `--sessions`: list saved session paths for the current directory.
- `--session /path/to/session.jsonl`: resume a specific session from its original working directory.

Sessions are stored under `~/.rio/sessions/`. Use `/new` to start a fresh conversation, `/quit` to exit, and `@` to open the file menu. Enter submits; Ctrl+J inserts a newline.

## Tests

Run the core tests without API keys or network requests:

```bash
bun test packages/core/test
```

Tests cover tool results, approval rejection, cancellation, turn limits, and restoring context from compacted sessions.

The session-restoration test currently saves a session under `~/.rio/sessions/`.

## Structure

| Package | Purpose |
| --- | --- |
| `packages/ai` | Provider adapters, streaming, and shared message/tool types |
| `packages/core` | Agent loop and session storage |
| `packages/tools` | Filesystem, search, and Bash tools |
| `packages/tui` | Terminal interface and input handling |

## Still in progress

Interactive session picker, broader tool cancellation, broader test coverage, and remaining settings and UI work.

