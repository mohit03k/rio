import { expect, test } from "bun:test";
import { runLoop } from "../src/agent/loop";
import type { Message, Provider } from "ai/types/provider";
import type { Tool } from "ai/types/tool";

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


