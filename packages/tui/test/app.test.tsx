import { expect, mock, spyOn, test } from "bun:test";
import { render } from "ink";
import { PassThrough } from "node:stream";
import { mkdtempSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import chalk from "chalk";
import { SessionStore } from "core/session/SessionStore";
import type { Message, Provider } from "ai/types/provider";

const requests: Message[][] = [];
let cancellationCommand: string | undefined;

function temporarySession() {
  const directory = mkdtempSync(join(tmpdir(), "rio-tui-test-"));
  const filepath = join(directory, "session.jsonl");
  writeFileSync(filepath, JSON.stringify({
    type: "session", version: 1, id: crypto.randomUUID(),
    cwd: process.cwd(), provider: "openrouter", model: "test-model",
    createdAt: new Date().toISOString(),
  }) + "\n");
  return { directory, session: SessionStore.load(filepath) };
}
let finishStream: () => void;
const streamGate = new Promise<void>(resolve => { finishStream = resolve; });

const provider: Provider = {
  name: "test",
  defaultModel: "test-model",
  async *stream({ messages }) {
    requests.push([...messages]);
    const usage = { input: 1, output: 1 };
    if (cancellationCommand !== undefined) {
      const lastUser = messages.filter(message => message.role === "user").at(-1);
      if (lastUser?.content === "Run a long command") {
        yield {
          type: "done",
          message: {
            role: "assistant",
            content: [{ type: "tool_call", id: "bash-1", name: "bash", arguments: { command: cancellationCommand } }],
            usage, stopReason: "toolUse",
          },
        };
      } else {
        yield { type: "text_delta", delta: "Ready again." };
        yield {
          type: "done",
          message: { role: "assistant", content: [{ type: "text", text: "Ready again." }], usage, stopReason: "stop" },
        };
      }
    } else if (requests.length === 1) {
      yield { type: "text_delta", delta: "Looking" };
      await streamGate;
      yield { type: "text_delta", delta: " now" };
      yield {
        type: "done",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Looking now" },
            { type: "tool_call", id: "read-1", name: "read", arguments: { path: "package.json" } },
          ],
          usage,
          stopReason: "toolUse",
        },
      };
    } else if (requests.length === 2) {
      yield { type: "text_delta", delta: "Finished reading." };
      yield {
        type: "done",
        message: { role: "assistant", content: [{ type: "text", text: "Finished reading." }], usage, stopReason: "stop" },
      };
    } else {
      throw new Error("Test provider failed");
    }
  },
};

mock.module("ai/providers", () => ({ getProvider: () => provider }));
const { default: App } = await import("../source/app.js");

async function waitFor(check: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return;
    await Bun.sleep(20);
  }
  throw new Error("Timed out waiting for UI update");
}

// Apply the cursor/erase sequences Ink uses, so tests check screen positions,
// not just whether the expected text appeared somewhere in stdout.
function terminalLines(output: string): string[] {
  const lines: string[] = [""];
  let row = 0;
  let column = 0;
  const tokens = output.match(/\u001b\[[0-?]*[ -/]*[@-~]|\r|\n|[^\u001b\r\n]+/g) ?? [];

  for (const token of tokens) {
    if (token === "\r") column = 0;
    else if (token === "\n") {
      row++;
      column = 0; // A terminal normally maps LF to CRLF for stdout.
    } else if (token.startsWith("\u001b[")) {
      const command = token.at(-1);
      const parameter = token.slice(2, -1);
      const count = Number(parameter) || 1;
      if (command === "A") row = Math.max(0, row - count);
      if (command === "B") row += count;
      if (command === "E") { row += count; column = 0; }
      if (command === "G") column = count - 1;
      if (command === "K") {
        lines[row] = parameter === "2" ? "" : (lines[row] ?? "").slice(0, column);
      }
    } else {
      const line = (lines[row] ?? "").padEnd(column, " ");
      lines[row] = line.slice(0, column) + token + line.slice(column + token.length);
      column += token.length;
    }
  }
  return lines.map(line => line.trimEnd());
}

test("streams text, runs a tool, retains history, handles errors and resets model history", async () => {
  const savedKey = process.env.OPENROUTER_API;
  process.env.OPENROUTER_API = "test-key";
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true, setRawMode() {}, ref() {}, unref() {},
  });
  const stdout = Object.assign(new PassThrough(), { columns: 100 });
  let lastFrame = "";
  stdout.on("data", chunk => { lastFrame = chunk.toString(); });
  const fixture = temporarySession();
  const nextFixture = temporarySession();
  const createSession = spyOn(SessionStore, "create").mockReturnValue(nextFixture.session);
  const ui = render(<App initialSession={fixture.session} />, {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    debug: true,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  const frame = () => lastFrame;
  async function submit(text: string) {
    await Bun.sleep(60);
    stdin.write(text);
    await waitFor(() => frame().includes(`> ${text}`));
    await Bun.sleep(80);
    stdin.write("\r");
  }

  try {
    await Bun.sleep(50);
    await submit("Read the package");
    await waitFor(() => frame().includes("Looking"));
    expect(frame()).toContain("Working...");

    // Input while the agent runs must not start another run.
    stdin.write("duplicate");
    await Bun.sleep(50);
    stdin.write("\r");
    await Bun.sleep(50);
    expect(requests).toHaveLength(1);
    finishStream!();

    await waitFor(() => frame().includes("Finished reading.") && !frame().includes("Working..."));
    expect(frame()).toContain("read: done");
    expect(frame().match(/Looking now/g)).toHaveLength(1);
    expect(requests[1]?.some(message => message.role === "toolResult")).toBe(true);

    await submit("Follow up");
    await waitFor(() => frame().includes("Test provider failed"));
    expect(requests[2]?.filter(message => message.role === "user")).toHaveLength(2);
    expect(frame()).not.toContain("Working...");

    // A failed run must still allow the user to submit again.
    await submit("Try again");
    await waitFor(() => requests.length === 4 && !frame().includes("Working..."));
    expect(requests[3]?.some(message => message.role === "user" && message.content === "Follow up")).toBe(true);

    await Bun.sleep(60);
    stdin.write("/");
    await Bun.sleep(60);
    stdin.write("new");
    await Bun.sleep(60);
    stdin.write("\r");
    await waitFor(() => !frame().includes("> /new"));
    // Static output remains in scrollback, but the next request has fresh history.
    await submit("Fresh conversation");
    await waitFor(() => requests.length === 5);
    expect(requests[4]?.filter(message => message.role === "user")).toHaveLength(1);
    expect(requests[4]?.[0]).toEqual({ role: "user", content: "Fresh conversation" });
  } finally {
    ui.unmount();
    ui.cleanup();
    createSession.mockRestore();
    rmSync(nextFixture.directory, { recursive: true, force: true });
    rmSync(fixture.directory, { recursive: true, force: true });
    if (savedKey === undefined) delete process.env.OPENROUTER_API;
    else process.env.OPENROUTER_API = savedKey;
  }
});

test.each([
  ["Escape", "\u001b"],
  ["Ctrl+C", "\u0003"],
])("%s cancels a running Bash tool and accepts another prompt", async (_name, key) => {
  const savedKey = process.env.OPENROUTER_API;
  process.env.OPENROUTER_API = "test-key";
  const fixture = temporarySession();
  const readyFile = join(fixture.directory, "ready");
  cancellationCommand = `echo started > '${readyFile}'; sleep 30 & wait`;
  requests.length = 0;

  const stdin = Object.assign(new PassThrough(), {
    isTTY: true, setRawMode() {}, ref() {}, unref() {},
  });
  const stdout = Object.assign(new PassThrough(), { columns: 100 });
  let frame = "";
  stdout.on("data", chunk => { frame = chunk.toString(); });
  const ui = render(<App initialSession={fixture.session} />, {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    debug: true, exitOnCtrlC: false, patchConsole: false,
  });

  async function submit(text: string) {
    await Bun.sleep(80);
    stdin.write(text);
    await waitFor(() => frame.includes(`> ${text}`));
    await Bun.sleep(80);
    stdin.write("\r");
  }

  try {
    await submit("Run a long command");
    await waitFor(() => existsSync(readyFile) && frame.includes("bash: running..."));
    await Bun.sleep(80);
    stdin.write(key);
    await waitFor(() => frame.includes("bash: cancelled") && !frame.includes("Working..."));
    expect(frame).toContain("Run aborted");
    expect(requests).toHaveLength(1);

    const savedMessages = SessionStore.load(fixture.session.filepath).getMessages();
    expect(savedMessages.some(message =>
      message.role === "toolResult" && message.isCancelled && message.isError,
    )).toBe(true);

    await submit("Continue chatting");
    await waitFor(() => frame.includes("Ready again.") && !frame.includes("Working..."));
    expect(requests).toHaveLength(2);
    expect(requests[1]?.some(message =>
      message.role === "toolResult" && message.isCancelled,
    )).toBe(true);
  } finally {
    // If an assertion fails while running, still cancel the spawned command.
    stdin.write("\u001b");
    await Bun.sleep(80);
    ui.unmount();
    ui.cleanup();
    cancellationCommand = undefined;
    rmSync(fixture.directory, { recursive: true, force: true });
    if (savedKey === undefined) delete process.env.OPENROUTER_API;
    else process.env.OPENROUTER_API = savedKey;
  }
});

test("typing keeps one prompt row and does not redraw completed history taller than the terminal", async () => {
  // Background padding is trimmed when colors are disabled; enable it to test box width.
  const previousColorLevel = chalk.level;
  chalk.level = 1;
  const fixture = temporarySession();
  for (let index = 0; index < 30; index++) {
    fixture.session.appendMessage({ role: "user", content: `history-marker-${index}` });
  }

  const stdin = Object.assign(new PassThrough(), {
    isTTY: true, setRawMode() {}, ref() {}, unref() {},
  });
  const stdout = Object.assign(new PassThrough(), { columns: 100, rows: 24, isTTY: true });
  const chunks: string[] = [];
  let output = "";
  stdout.on("data", chunk => {
    chunks.push(chunk.toString());
    output += chunk.toString();
  });
  const ui = render(<App initialSession={fixture.session} />, {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
  });

  try {
    await waitFor(() => chunks.join("").includes("history-marker-29"));
    const promptRow = stripVTControlCharacters(output).split("\n")
      .find(line => line.includes("history-marker-0"));
    expect(promptRow?.length).toBe(100);
    await Bun.sleep(100);
    chunks.length = 0;

    stdin.write("/");
    await waitFor(() => stripVTControlCharacters(chunks.join("")).includes("Select model provider"));
    await Bun.sleep(80);
    for (const letter of ["c", "o"]) {
      stdin.write(letter);
      await Bun.sleep(80);
    }
    await waitFor(() => stripVTControlCharacters(chunks.join("")).includes("> /co"));
    expect(terminalLines(output).filter(line => line.startsWith("> "))).toEqual(["> /co"]);

    const updates = chunks.join("");
    expect(updates).not.toContain("history-marker-");
    expect(updates).not.toContain("\u001b[2J");
    expect(updates).not.toContain("\u001b[3J");
  } finally {
    ui.unmount();
    ui.cleanup();
    chalk.level = previousColorLevel;
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});
