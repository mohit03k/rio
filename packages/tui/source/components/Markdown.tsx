import { Text } from "ink";
import { useMemo } from "react";
import { Marked } from "marked";
import { markedTerminal } from "marked-terminal";

const parser = new Marked(); // marked is used for parsing the heading, block, contents from Markdown
// and marked-terminal is used for rendering those in shell using ansi

parser.use(
	markedTerminal({
		reflowText: false,
		showSectionPrefix: false,
	}),
);

export function Markdown({ text }: { text: string }) {
	const formatted = useMemo(
		() => parser.parse(text, { async: false }).trimEnd(),
		[text],
	);

	return <Text>{formatted}</Text>;
}
