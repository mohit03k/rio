import { expect, test } from "bun:test";
import { runLoop } from "../src/agent/loop";
import type { Message, Provider } from "ai/types/provider";
import type { Tool } from "ai/types/tool";
import { SessionStore } from "../src/session/SessionStore";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("context below budget skips automatic compaction", async () => {
  let providerCalls = 0;
  let compactions = 0;
  const messages: Message[] = [{ role: "user", content: "Say hello" }];

  const fakeProvider: Provider = {
    name: "fake",
    defaultModel: "test-model",
    async *stream({ messages: received }) {
      providerCalls++;
      expect(received).toEqual([{ role: "user", content: "Say hello" }]);

      yield {
        type: "done",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Hello" }],
          usage: { input: 0, output: 0 },
          stopReason: "stop",
        },
      };
    },
  };

  await runLoop({
    provider: fakeProvider,
    model: "test-model",
    messages,
    tools: [],
    contextWindow: 10_000,
    reservedOutputTokens: 1_000,
    compactContext: async () => {
      compactions++;
      return null;
    },
    onEvent: () => {},
    maxTurns: 1,
  });

  expect(compactions).toBe(0);
  expect(providerCalls).toBe(1);
});

test("context above budget is compacted before the provider request", async () => {
  let providerCalls = 0;
  let compactions = 0;
  const latest: Message = { role: "user", content: "Continue the task" };
  const messages: Message[] = [
    { role: "user", content: "x".repeat(40_000) },
    latest,
  ];
  const reduced: Message[] = [
    { role: "user", content: "Summary of earlier conversation" },
    latest,
  ];

  const fakeProvider: Provider = {
    name: "fake",
    defaultModel: "test-model",
    async *stream({ messages: received }) {
      providerCalls++;
      expect(compactions).toBe(1);
      expect(received).toEqual([
        { role: "user", content: "Summary of earlier conversation" },
        latest,
      ]);

      yield {
        type: "done",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Continuing" }],
          usage: { input: 0, output: 0 },
          stopReason: "stop",
        },
      };
    },
  };

  await runLoop({
    provider: fakeProvider,
    model: "test-model",
    messages,
    tools: [],
    contextWindow: 10_000,
    reservedOutputTokens: 1_000,
    compactContext: async received => {
      compactions++;
      expect(providerCalls).toBe(0);
      expect(received).toBe(messages);
      return reduced;
    },
    onEvent: () => {},
    maxTurns: 1,
  });

  expect(compactions).toBe(1);
  expect(providerCalls).toBe(1);
  expect(reduced.at(-1)).toMatchObject({
    role: "assistant",
    content: [{ type: "text", text: "Continuing" }],
  });
});

test("rejected approval prevents tool execution", async () => {
  // Fake model requests Bash
  //         ↓
  // Real loop asks for approval
  //         ↓
  // Test answers “no”
  //         ↓
  // Loop skips Bash and records a rejection
  //         ↓
  // Fake model receives that rejection and finishes
  //
  let providerCalls = 0;
  let executed = false;

  const fakeProvider: Provider = {
    name: "fake",
    defaultModel: "test-model",

    async *stream({ messages }) {
      providerCalls++;

      if (providerCalls === 1) { // on first run this branch will run
        // Pretend the model requested a Bash command.
        yield {
          type: "done",
          message: {
            role: "assistant",
            content: [{
              type: "tool_call",
              id: "call-1",
              name: "bash",
              arguments: { command: "echo hello" },
            }],
            usage: { input: 0, output: 0 },
            stopReason: "toolUse",
          },
        };
      } else {
        // Check that the loop sent the rejection back.
        expect(messages.at(-1)).toMatchObject({ // this method returns last element of array 
          role: "toolResult",
          toolCallId: "call-1",
          isError: true,
        });
        expect(messages.at(-1)?.content).toContain(
          "User rejected",
        );

        yield {
          type: "done",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Command rejected." }],
            usage: { input: 0, output: 0 },
            stopReason: "stop",
          },
        };
      }
    },
  };

  const fakeBash: Tool = {
    name: "bash",
    description: "Fake Bash for testing",
    parameters: { type: "object", properties: {} },

    async execute() {
      executed = true;
      return { content: "hello", isError: false };
    },
  };

  const messages: Message[] = [{ role: "user", content: "Run echo hello" }]
  await runLoop({
    provider: fakeProvider,
    model: "test-model",
    messages,
    tools: [fakeBash],
    approveTool: async () => false,
    onEvent: () => { },
    maxTurns: 2,
  })

  expect(executed).toBe(false)
  expect(providerCalls).toBe(2)

});


test("tool failure reaches the model as an error", async () => {
  let providerCalls = 0;
  let executed = false;
  const fakeProvider: Provider = {
    name: "fake",
    defaultModel: "test-model",
    async *stream({ messages }) {
      providerCalls++;

      if (providerCalls == 1) {
        yield {
          type: "done",
          message: {
            role: "assistant",
            content: [{ type: "tool_call", id: "call-1", name: "read", arguments: { path: "fake.txt" } }],
            usage: { input: 0, output: 0 },
            stopReason: "toolUse"
          }
        }
      } else {
        expect(messages.at(-1)).toMatchObject({
          role: "toolResult",
          toolCallId: "call-1",
          isError: true,
        })
        expect(messages.at(-1)?.content).toContain("file not exist")

        yield {
          type: "done",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Read failed." }],
            usage: { input: 0, output: 0 },
            stopReason: "stop",
          },
        }
      }
    },
  }

  const fakeRead: Tool = {
    name: "read",
    description: "Fake Read for testing",
    parameters: { type: "object", properties: {} },
    async execute() {
      executed = true
      return { content: "file not exist", isError: true }
    },
  }

  const messages: Message[] = [{ role: "user", content: "read this file" }]
  await runLoop({ provider: fakeProvider, model: "test-model", messages, tools: [fakeRead], onEvent: () => { } })

  expect(executed).toBe(true)
  expect(providerCalls).toBe(2);
});

test("cancellation stops the run", async () => {
  // this test pretends the user cancels/ presses ctrl c or aborting while a tool is running
  let providerCalls = 0;
  let executed = false;
  const controller = new AbortController(); // think of it as stop button. its .signal tells the loop or tools when someone presses it

  const fakeProvider: Provider = {
    name: "fake",
    defaultModel: "test-model",
    async *stream() {
      providerCalls++;

      if (providerCalls == 1) {
        yield {
          type: "done",
          message: {
            role: "assistant",
            content: [{
              type: "tool_call",
              id: "call-1",
              name: "read",
              arguments: { path: "fake.txt" },
            }],
            usage: { input: 0, output: 0 },
            stopReason: "toolUse",
          },
        }
      }
    },
  }

  const fakeRead: Tool = {
    name: "read",
    description: "Fake Read for testing",
    parameters: { type: "object", properties: {} },
    async execute(_args, context) {
      executed = true;

      expect(context?.signal).toBe(controller.signal)

      controller.abort(new Error("Test cancelled"))

      return { content: "Read cancelled", isError: true, isCancelled: true }
    },
  }

  const messages: Message[] = [{ role: "user", content: "read this file" }]

  const error = await runLoop({
    provider: fakeProvider,
    model: "test-model",
    messages,
    tools: [fakeRead],
    onEvent: () => { },
    signal: controller.signal,
  }).catch(error => error);

  expect(error).toBe(controller.signal.reason);
  expect(executed).toBe(true);
  expect(providerCalls).toBe(1);

  expect(messages.at(-1)).toMatchObject({
    role: "toolResult",
    toolCallId: "call-1",
    content: "Read cancelled",
    isError: true,
    isCancelled: true,
  });
})

test("turn limit stops repeated tool calls", async () => {
  let providerCalls = 0;
  let executed = 0;

  const fakeProvider: Provider = {
    name: "fake",
    defaultModel: "test-model",
    async *stream() {
      providerCalls++;

      yield {
        type: "done",
        message: {
          role: "assistant",
          content: [{
            type: "tool_call",
            id: `call-${providerCalls}`,
            name: "read",
            arguments: { path: "fake.txt" },
          }],
          usage: { input: 0, output: 0 },
          stopReason: "toolUse",
        },
      }
    },
  }

  const fakeRead: Tool = {
    name: "read",
    description: "Fake Read for testing",
    parameters: { type: "object", properties: {} },
    async execute() {
      executed++
      return { content: "hello", isError: false };
    },
  }

  const messages: Message[] = [{ role: "user", content: "hi there explore the codebase" }]

  const turns = 3;
  const error = await runLoop({ provider: fakeProvider, model: "test-model", messages, tools: [fakeRead], onEvent: () => { }, maxTurns: turns }).catch(error => error)
  expect(executed).toBe(3)
  expect(providerCalls).toBe(3)
  expect(error).toBeInstanceOf(Error);
  expect(error.message).toBe(`stopped after maxTurns ${turns}`);
})

test("loading a compacted session restores the correct context", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rio-session-test-"));

  try {
    // create() builds the header without writing a session file.
    const header = SessionStore.create(process.cwd(), "fake", "test-model").header;
    const filepath = join(directory, "session.jsonl");
    await writeFile(filepath, JSON.stringify(header) + "\n");
    const session = SessionStore.load(filepath);

    const first: Message = { role: "user", content: "some long conversation" };
    const recent: Message = { role: "user", content: "Now add tests" };

    session.appendMessage(first);
    session.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "fake text from assistant" }],
      usage: { input: 0, output: 0 },
      stopReason: "stop",
    });
    session.appendMessage(recent);
    session.appendCompaction("fake summary of chat", recent);

    const restored = SessionStore.load(filepath);
    expect(restored.getContextMessages()).toEqual([
      first,
      { role: "user", content: "Summary of earlier conversation:\n\nfake summary of chat" },
      recent,
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
})

test("successful agent run", async () => {
  let providerCalls = 0;
  let executed = 0;

  const fakeProvider: Provider = {
    name: "fake",
    defaultModel: "test-model",
    async *stream({ messages }) {
      providerCalls++;

      if (providerCalls === 1) {
        yield {
          type: "done",
          message: {
            role: "assistant",
            content: [{
              type: "tool_call",
              id: "call-1",
              name: "read",
              arguments: { path: "fake.txt" },
            }],
            usage: { input: 0, output: 0 },
            stopReason: "toolUse",
          },
        };
      } else {
        expect(messages.at(-1)).toMatchObject({
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "read",
          content: "hello",
          isError: false,
        });

        yield {
          type: "done",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "The file contains hello." }],
            usage: { input: 0, output: 0 },
            stopReason: "stop",
          },
        };
      }
    },
  }

  const fakeRead: Tool = {
    name: "read",
    description: "Fake Read for testing",
    parameters: { type: "object", properties: {} },
    async execute() {
      executed++
      return { content: "hello", isError: false };
    },
  }

  const messages: Message[] = [
    { role: "user", content: "Read fake.txt" },
  ];

  await runLoop({
    provider: fakeProvider,
    model: "test-model",
    messages,
    tools: [fakeRead],
    onEvent: () => { },
    maxTurns: 2,
  });

  expect(executed).toBe(1);
  expect(providerCalls).toBe(2);
  expect(messages.at(-1)).toMatchObject({
    role: "assistant",
    content: [{ type: "text", text: "The file contains hello." }],
    stopReason: "stop",
  });
});

test("tool throws an exception", async () => {
  let providerCalls = 0;

  const tool_failed = new Error("Read failed");
  const fakeProvider: Provider = {
    name: "fake",
    defaultModel: "test-model",
    async *stream({ messages }) {
      providerCalls++;

      if (providerCalls === 1) {
        yield {
          type: "done",
          message: {
            role: "assistant",
            content: [{
              type: "tool_call",
              id: "call-1",
              name: "read",
              arguments: { path: "fake.txt" },
            }],
            usage: { input: 0, output: 0 },
            stopReason: "toolUse",
          },
        };
      } else {
        expect(messages.at(-1)).toMatchObject({
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "read",
          content: `Error while tool call ${tool_failed}`,
          isError: true,
        });
        yield {
          type: "done",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "read tool failed" }],
            usage: { input: 0, output: 0 },
            stopReason: "stop",
          },
        };

      }
    },
  }

  const fakeRead: Tool = {
    name: "read",
    description: "Fake Read for testing",
    parameters: { type: "object", properties: {} },
    async execute() {
      //exception
      throw tool_failed;
    },
  }

  const messages: Message[] = [{ role: "user", content: "do something cool" }]

  await runLoop({
    provider: fakeProvider,
    model: "test-model",
    messages,
    tools: [fakeRead],
    onEvent: () => { },
    maxTurns: 2
  });
  expect(providerCalls).toBe(2);
  expect(messages.at(-1)).toMatchObject({
    role: "assistant",
    content: [{ type: "text", text: "read tool failed" }],
    stopReason: "stop",
  });
})
