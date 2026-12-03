import { Box, Text, useInput } from "ink";

type ApprovalPromptProps = {
	command: string
	onAnswer: (approved: boolean) => void
	onAbort: () => void
}

export function ApprovalPrompt({ command, onAnswer, onAbort }: ApprovalPromptProps) {
	useInput((input, key) => {
		if (key.ctrl && input === "c") { // if canclled . abort
			onAbort();
			return;
		}

		if (key.escape) {
			onAnswer(false);
			return;
		}

		if (key.ctrl || key.meta) return;

		if (input.toLowerCase() === "y") onAnswer(true);
		if (input.toLowerCase() === "n") onAnswer(false);
	});

	return (
		<Box flexDirection="column" borderStyle="round" paddingX={1}>
			<Text bold>Allow Bash command?</Text>
			<Text dimColor>Directory: {process.cwd()}</Text>
			<Text>{command}</Text>
			<Text>[y] Allow once · [n / Esc] Reject · Ctrl+C cancels run</Text>
		</Box >
	)
}
