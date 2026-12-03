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
		<Box
			flexDirection="column"
			borderStyle="round"
			borderColor="gray"
			paddingX={2}
			paddingY={1}
			width="100%"
		>
			<Text bold color="yellow">Permission required</Text>
			<Text>Run this Bash command?</Text>
			<Text dimColor>In {process.cwd()}</Text>

			<Box marginY={1} paddingLeft={1}>
				<Text>{`$ ${command}`}</Text>
			</Box>

			<Box flexDirection="column">
				<Text><Text bold color="yellow">y</Text> Allow once</Text>
				<Text color="#d98b8b"><Text bold>n</Text> Reject</Text>
			</Box>
			<Text dimColor>Esc to reject · Ctrl+C to cancel the run</Text>
		</Box >
	)
}
