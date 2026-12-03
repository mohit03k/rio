import { expect, test } from "bun:test";
import { render } from "ink";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { InputPrompt } from "../source/components/InputPrompt.js";

test.each([
  ["LF", "first line\nsecond line\nthird line"],
  ["CRLF", "first line\r\nsecond line\r\nthird line"],
  ["CR", "first line\rsecond line\rthird line"],
])("pastes %s lines without submitting or losing text", async (_name, pasted) => {
  const submitted: string[] = [];
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const stdout = Object.assign(new PassThrough(), { columns: 100, rows: 40 });
  let frame = "";
  stdout.on("data", chunk => { frame = stripVTControlCharacters(chunk.toString()); });
  const ui = render(<InputPrompt
    context={{ exit() {}, openLogin() {}, newSession() {}, selectModel() {}, async compactSession() {} }}
    currentModel="test"
    isRunning={false}
    onAbort={() => {}}
    onSubmit={async prompt => { submitted.push(prompt); }}
  />, { stdin: stdin as unknown as NodeJS.ReadStream, stdout: stdout as unknown as NodeJS.WriteStream, debug: true, exitOnCtrlC: false });

  try {
    await Bun.sleep(30);
    stdin.write(pasted);
    await Bun.sleep(30);
    expect(submitted).toEqual([]);
    expect(frame).toContain("first line\nsecond line\nthird line");
    stdin.write("\u001b[D"); // Editing inside pasted text still works.
    await Bun.sleep(30);
    stdin.write("!");
    await Bun.sleep(30);
    stdin.write("\r");
    await Bun.sleep(30);
    expect(submitted).toEqual(["first line\nsecond line\nthird lin!e"]);
  } finally {
    ui.unmount();
    ui.cleanup();
  }
});
