import { readFile } from "node:fs/promises"
import type { Tool } from "ai/types/tool"
import path, { resolve } from "node:path"
import { existsSync } from "node:fs";
import { DEFAULT_MAX_BYTES, truncateHead } from "./utils/truncate";

const DEFAULT_READ_LIMIT = 200;

export const readTool: Tool = {
  name: "read",
  description: `Read a file with line numbers. Defaults to ${DEFAULT_READ_LIMIT} lines, capped at ${DEFAULT_MAX_BYTES / 1024}KB. Use offset to continue reading.`,
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Path to the file, relative to the current folder"
      },
      offset: {
        type: "integer",
        minimum: 1,
        description: "Line number to start reading from (1-indexed, optional)",
      },
      limit: {
        type: "integer",
        minimum: 1,
        description: `Max number of lines to read (optional, default: ${DEFAULT_READ_LIMIT})`,
      },
    },
    required: ["path"]
  },
  async execute(args, _context?: { signal?: AbortSignal }) {
    if (typeof args.path !== "string") {
      return {
        content: "Invalid argument: path must be strings.",
        isError: true,
      };
    }

    const offset = args.offset ?? 1;
    const limit = args.limit ?? DEFAULT_READ_LIMIT;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 1 ||
        typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1) {
      return { content: "offset and limit must be positive integers.", isError: true };
    }

    const filePath = resolve(args.path);
    if (!existsSync(filePath)) return { content: `File not found: ${filePath}`, isError: true }

    const raw = await readFile(path.resolve(process.cwd(), args.path), "utf8")
    const lines = raw.split("\n");
    // Drop the empty trailing element a final newline produces.
    if (lines.at(-1) === "") lines.pop();

    const start = offset - 1;
    const limited = lines.slice(start, start + limit);

    // Prefix each line with its absolute line number, e.g. "11\tconst x = 1;".
    const numbered = limited.map((line, i) => `${start + i + 1}\t${line}`).join("\n");
    const result = truncateHead(numbered, limit);
    const shown = result.content === "" ? 0 : result.content.split("\n").length;

    // A single oversized line cannot be paginated using line offsets.
    if (shown === 0 && limited.length > 0) {
      return {
        content: `Line ${offset} exceeds the ${DEFAULT_MAX_BYTES / 1024}KB output limit. Use bash to extract a smaller portion of this line.`,
        isError: true,
      };
    }

    let content = result.content;
    if (start + shown < lines.length) {
      content += `\n\n[Output truncated. Continue with offset=${offset + shown}.]`;
    }
    return { content, isError: false }
  },
}
