import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTool } from "../src/readTool";
import { DEFAULT_MAX_BYTES } from "../src/utils/truncate";

test("read defaults to 200 lines and continues at the next unread line", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rio-read-"));
  const path = join(directory, "file.txt");
  try {
    await writeFile(path, Array.from({ length: 205 }, (_, i) => `line ${i + 1}`).join("\n") + "\n");
    const first = await readTool.execute({ path });
    expect(first.content).toContain("200\tline 200");
    expect(first.content).not.toContain("201\tline 201");
    expect(first.content).toContain("offset=201");
    const next = await readTool.execute({ path, offset: 201, limit: 5 });
    expect(next.content.split("\n")).toHaveLength(5);
    expect(next.content).toStartWith("201\tline 201");
    expect(next.content).not.toContain("truncated");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("read byte limit keeps complete UTF-8 lines and reports the correct offset", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rio-read-"));
  const path = join(directory, "file.txt");
  try {
    const line = "😀".repeat(7000);
    await writeFile(path, `${line}\n${line}`);
    const result = await readTool.execute({ path });
    expect(result.content).toBe(`1\t${line}\n\n[Output truncated. Continue with offset=2.]`);
    expect(Buffer.byteLength(result.content)).toBeLessThan(DEFAULT_MAX_BYTES);
    const next = await readTool.execute({ path, offset: 2 });
    expect(next.content).toBe(`2\t${line}`);

    await writeFile(path, "x".repeat(DEFAULT_MAX_BYTES));
    const oversized = await readTool.execute({ path });
    expect(oversized.isError).toBe(true);
    expect(oversized.content).toContain("Line 1 exceeds");
    expect(oversized.content).not.toContain("offset=1");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("read rejects invalid pagination arguments before filesystem access", async () => {
  for (const args of [{ offset: "2" }, { offset: 0 }, { limit: -1 }, { limit: 1.5 }]) {
    const result = await readTool.execute({ path: "/missing-file", ...args });
    expect(result).toEqual({ content: "offset and limit must be positive integers.", isError: true });
  }
});
