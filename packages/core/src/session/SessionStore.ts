import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Message } from "ai/types/provider";
import type {
  CompactionEntry,
  MessageEntry,
  SessionEntry,
  SessionHeader,
} from "./types";
import { getSessionDirectory } from "./path";
import { contextLimits } from "ai/model";

export class SessionStore {
  private constructor(
    public readonly filepath: string,
    public readonly header: SessionHeader,
    private entries: MessageEntry[],
    private hasWrittenFile: boolean,
  ) { }

  private latestCompaction: CompactionEntry | undefined

  static create(
    cwd: string,
    provider: string,
    model: string,
    system?: string
  ): SessionStore {
    const directory = realpathSync(cwd);

    // building creating new sesion check for contextWindow for this provider
    const contextWindow = contextLimits[provider]?.[model];
    const header: SessionHeader = {
      type: "session",
      version: 1,
      id: crypto.randomUUID(),
      cwd: directory,
      provider,
      model,
      createdAt: new Date().toISOString(),
      ...(system !== undefined ? { system } : {}),
      // This saves the limit for new sessions when the model is known.
      ...(contextWindow !== undefined ? { contextWindow } : {}),
    };

    const filepath = join(
      getSessionDirectory(directory),
      `${header.id}.jsonl`,
    );

    // Create the actual file only when the first message arrives. currently we just only returning the class
    return new SessionStore(filepath, header, [], false);
  }

  static load(filepath: string): SessionStore {
    const absolutePath = resolve(filepath);
    const content = readFileSync(absolutePath, "utf8");

    // Refuse a potentially interrupted write rather than append onto it.
    if (!content.endsWith("\n")) { // if final line in .jsonl doesnt ends with \n
      throw new Error("Session file has an incomplete final line.");
    }

    const lines = content.trimEnd().split("\n");

    // These assertions describe Rio's own file format.
    const header = JSON.parse(lines[0]!) as SessionHeader; // parse the very first line of .jsonl which is header

    if (header.type !== "session" || header.version !== 1) {
      throw new Error("Unsupported session format.");
    }

    const entries: MessageEntry[] = [];
    // when loading a session file. check if it was compacted. and 
    let latestCompaction: CompactionEntry | undefined

    for (const line of lines.slice(1)) { // starts after header line
      const entry = JSON.parse(line) as SessionEntry;

      if (entry.type === "message") {
        entries.push(entry);
      } else if (entry.type === "compaction") {
        // so this gets latestCompaction entry no matter how many times it got called
        latestCompaction = entry
      } else {
        throw new Error("Unexpected session entry")
      }

    }

    const store = new SessionStore( // return the session with all entries. so tui will reconstruct the chat
      absolutePath,
      header,
      entries,
      true,
    );
    store.latestCompaction = latestCompaction
    return store
  }

  static list(cwd: string): string[] {
    const directory = getSessionDirectory(cwd);

    if (!existsSync(directory)) {
      return [];
    }

    return readdirSync(directory)
      .filter(name => name.endsWith(".jsonl"))
      .map(name => join(directory, name))
      .sort(
        (a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs, // newest to oldest sorted chatts
      );
  }

  getMessages(): Message[] {
    return this.entries.map(entry => entry.message);
  }

  // Summary + recent messages if compaction is called. otherwise all messages
  getContextMessages(): Message[] {
    const compaction = this.latestCompaction;
    if (!compaction) {
      return this.getMessages();
    }

    const startIndex = this.entries.findIndex(
      entry => entry.id === compaction.firstKeptEntryId, // the very first session entry message id
    );
    if (startIndex === -1) {
      throw new Error("Compaction boundary message not found.");
    }

    const firstUserIndex = this.entries.findIndex(
      entry => entry.message.role === "user",
    );

    const pinned: Message[] = [];

    // Don't duplicate it if recent history already contains it.
    if (firstUserIndex !== -1 && firstUserIndex < startIndex) {
      pinned.push(this.entries[firstUserIndex]!.message);
    }

    const summaryMessage: Message = {
      role: "user",
      content: `Summary of earlier conversation:\n\n${compaction.summary}`,
    };

    const recent = this.entries
      .slice(startIndex)
      .map(entry => entry.message);

    return [...pinned, summaryMessage, ...recent];
  }


  appendCompaction(summary: string, firstKeptMessage: Message) { // save a compaction record
    if (!summary.trim()) { // another safe check
      throw new Error("Cannot save an empty summary.");
    }
    const firstKeptEntry = this.entries.find(
      entry => entry.message === firstKeptMessage,
    );

    if (!firstKeptEntry) {
      throw new Error("Retained message not found in session.");
    }

    const entry: CompactionEntry = {
      type: "compaction",
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      summary: summary.trim(),
      firstKeptEntryId: firstKeptEntry.id,
    };

    appendFileSync(this.filepath, JSON.stringify(entry) + "\n")
    this.latestCompaction = entry;
  }

  appendMessage(message: Message): void {
    if (!this.hasWrittenFile) { // if file is not written with any message
      mkdirSync(dirname(this.filepath), { recursive: true }); // make the dir

      writeFileSync( // write the session file with first header message
        this.filepath,
        JSON.stringify(this.header) + "\n",
        { flag: "wx" }, // creates the file only if it doesnt exist
      );

      this.hasWrittenFile = true;
    }

    const entry: MessageEntry = {
      type: "message",
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      message,
    };

    appendFileSync(
      this.filepath,
      JSON.stringify(entry) + "\n",
    );

    // Update memory only after the write succeeds.
    this.entries.push(entry);
  }

  getContextWindow(): number | undefined {
    return this.header.contextWindow
      ?? contextLimits[this.header.provider]?.[this.header.model];
  }

  repairInterruptedTools(): void { // if the last message was tool call and agent loop was interrupted before result was recorded then append that 
    // as well in session
    const pending = new Map<string, { id: string; name: string }>();

    for (const { message } of this.entries) {
      if (message.role === "assistant") {
        for (const block of message.content) {
          if (block.type === "tool_call") {
            pending.set(block.id, {
              id: block.id,
              name: block.name,
            });
          }
        }
      }

      if (message.role === "toolResult") {
        pending.delete(message.toolCallId);
      }
    }

    for (const call of pending.values()) {
      this.appendMessage({
        role: "toolResult",
        toolCallId: call.id,
        toolName: call.name,
        isError: true,
        content:
          "Execution was interrupted before a result was recorded. " +
          "The outcome is unknown. Inspect current state before retrying.",
      });
    }
  }
}
