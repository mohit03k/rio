# tui

`tui` is a terminal user interface (TUI) for [Rio](https://github.com/rio-ai/rio), an AI coding assistant that runs in your terminal.

It lets you chat with an AI agent that can read and write files, run shell commands, search your codebase, and more — all from inside your terminal. Sessions are persisted to disk so you can resume conversations later.

## Features

- **Interactive chat** — send prompts and stream assistant responses in your terminal
- **Tool use** — the agent can read, write, edit, grep, find, list, and run bash commands (with your approval)
- **File references** — attach files to your prompt with `@path/to/file`
- **Sessions** — conversations are saved to disk; list, resume, or start new sessions
- **Markdown rendering** — assistant replies render as markdown in the terminal
- **API key management** — securely store and load your OpenRouter API key

## Install

```bash
$ npm install --global tui
```

## Usage

Run from inside a project directory:

```bash
$ tui
```

This starts a new session (or loads the most recent one for that directory) and opens the chat interface.

### CLI options

```
Usage
  $ tui [options]

Options
  --session <path>   Load a specific session file
  --continue         Resume the most recent session for this directory
  --sessions         List all session files for this directory and exit
```

Examples:

```bash
# Start a new session in the current directory
$ tui

# Resume the latest session
$ tui --continue

# List available sessions for this directory
$ tui --sessions

# Load a specific session file
$ tui --session path/to/session.json
```

### In-app commands

Once the TUI is running:

- Type a message and press **Enter** to send it to the agent
- Use `@path/to/file` in your message to attach file contents as context
- When the agent wants to run a bash command, an approval prompt appears — approve or deny it
- Press **Ctrl+C** to exit

## Project structure

```
packages/tui/
├── source/
│   ├── cli.tsx        # CLI entry point (argument parsing, session loading)
│   ├── app.tsx        # Main Ink React app (chat loop, tool execution)
│   └── components/    # UI components (input, history, approval, login, markdown, etc.)
├── test/              # AVA tests
├── readme.md
├── package.json
└── tsconfig.json
```

## Development

```bash
# Install dependencies
$ bun install

# Run type check + lint + tests
$ bun run test

# Start the CLI in dev mode
$ bun run cli

# Build for production
$ bun run build
```

## License

MIT