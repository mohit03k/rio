// the main agent loop

import type { AssistantMessage, Message } from "ai/types/provider";
import type { AgentOptions } from "./types";
import type { ToolResult } from "ai/types/tool";
import { estimateTokens } from "../compaction/summarize";


export async function runLoop({
  model,
  // Tools can use this signal to stop work already in progress.
  signal,
  tools, messages, system, maxTurns, provider, onEvent, approveTool, contextWindow, reservedOutputTokens = 16192, compactContext }: AgentOptions) {
  let iterations = 0;
  const push = (message: Message) => {
    messages.push(message)
    onEvent({ type: "message", message: message })
  }

  // before running the loop, calculate the budget
  const inputBudget = contextWindow === undefined ? undefined
    : Math.min(
      Math.floor(contextWindow * 0.85),
      contextWindow - reservedOutputTokens - 1024,
    );
  // run the agent Loop for max turns or 25 max before throwing error
  while (iterations < (maxTurns ? maxTurns : 25)) {
    iterations++;
    let assistant: AssistantMessage | undefined;

    // on every turn check if operation is aborted
    signal?.throwIfAborted();
    if (inputBudget !== undefined && estimateTokens(messages, system, tools) >= inputBudget) {
      if (inputBudget <= 0) {
        throw new Error("Context window is too small for the response budget.");
      }

      if (!compactContext) {
        throw new Error("Context budget reached, but compaction is unavailable.");
      }

      const compacted = await compactContext(messages);
      signal?.throwIfAborted();

      if (
        !compacted ||
        estimateTokens(compacted, system, tools) >= inputBudget
      ) {
        throw new Error(
          "Context is still too large after compaction. Start a new session or reduce the input.",
        );
      }

      messages = compacted;

    }
    for await (const event of provider.stream({ model, tools, messages, system, ...(signal ? { signal } : {}) })) {
      signal?.throwIfAborted();
      if (event.type == "text_delta") { // if the the event type is text delta just run onEvent
        onEvent({ type: "text_delta", text: event.delta }) // callback function 
      } else { // or else it should "done" with last assistant message
        assistant = event.message
      }
    }
    // this checks if the cancellation happened after the streaming is stopped
    signal?.throwIfAborted();

    if (!assistant) throw new Error("no assistant message for tool call");
    push(assistant);
    onEvent({ type: "turn_end", message: assistant });

    if (assistant.stopReason != "toolUse") { // if no tool use then return. this means the llm assistant 
      // returned either "stop"(if stream response stopped in between) or "length" (the chat stream is finished)
      return;
    }

    // else run all the tool in loop in content block of assistant message
    for (const block of assistant.content) {
      if (block.type != "tool_call") continue; // if no tool call continue
      signal?.throwIfAborted()

      onEvent({ type: "tool_start", call: block })

      let res: ToolResult;
      try {
        const tool = tools.find((t) => t.name === block.name);
        if (!tool) throw new Error(`unkown tool name from LLM ${block.name}`)

        // if tool call block is bash call. wait for approval from tui
        if (block.name == "bash") {
          const approved = await approveTool?.(block); // check is this function is defined. if yes then calls the function callback

          signal?.throwIfAborted()
          if (!approved) {
            // return to llm with rejection message
            res = {
              content:
                "User rejected this command. Do not retry without new permission.",
              isError: true,
            };
          } else {
            res = await tool.execute(
              block.arguments,
              signal ? { signal } : {},
            );
          }
        } else {
          res = await tool.execute(block.arguments, signal ? { signal } : {});
        }
      } catch (e) { // some error occured while executing tool. this shouldnt run generally as we do return error in tool calling
        signal?.throwIfAborted();

        res = {
          content: `Error while tool call ${e}`,
          isError: true
        }
      }
      onEvent({
        type: "tool_end", call: block, result: res.content, isError: res.isError,
        ...(res.isCancelled !== undefined ? { isCancelled: res.isCancelled } : {}),
      })
      // after tool call push it to messages array
      push({
        role: "toolResult",
        toolCallId: block.id,
        toolName: block.name,
        content: res.content,
        isError: res.isError,
        ...(res.isCancelled !== undefined ? { isCancelled: res.isCancelled } : {}),
      });
      // Save the tool's result before ending the cancelled run.
      signal?.throwIfAborted();
    }
    // after pushing tools result to messages the loop will run again and based on response if its tools use or "done"
  }
  throw new Error(`stopped after maxTurns ${maxTurns ? maxTurns : 25}`)
}
