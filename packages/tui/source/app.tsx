import { Box, Static, Text, useApp, useStdout } from "ink";
import BigText from "ink-big-text";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Message } from "ai/types/provider";
import { getProvider } from "ai/providers";
import { runLoop } from "core/agent/loop";
import { readTool, writeTool, editTool, bashTool, grepTool, findTool, lsTool } from "tools";
import { InputPrompt } from "./components/InputPrompt.js";
import { InputHistory } from "./components/InputHistory.js";
import { LoginPrompt } from "./components/LoginPrompt.js";
import { loadProviderApiKey, saveApiKey } from "./components/utils/auth.js";
import { SessionStore } from "core/session/SessionStore";
import { attachReferences } from "./components/utils/filemenu.js";
import { DEFAULT_SYSTEM_PROMPT } from "core/agent/systemPrompt"
import { estimateTokens, summarizeConversation } from "core/compaction/summarize"
import { Markdown } from "./components/Markdown.js";
import { ApprovalPrompt } from "./components/ApprovalPrompt.js";

const TOOLS = [readTool, writeTool, editTool, bashTool, grepTool, findTool, lsTool];

type ApprovalRequest = {
	command: string,
	resolve: (approved: boolean) => void
}

export type entryKind = "user" | "assistant" | "tool" | "error" | "info" | "warning";
type ChatEntry = { // to show in tui. what currently the agent is doing high level
	id: string;
	kind: entryKind;
	text: string;
	pending?: boolean;
};

function renderEntry(entry: ChatEntry) {
	const lines = entry.text.trimEnd().split("\n");
	const firstLine = lines[0];
	const outputLines = lines.slice(1);

	const firstOutputLine = outputLines.find(
		(line) => line.trim() !== ""
	);
	const remaining = Math.max(0, outputLines.length - (firstOutputLine ? 1 : 0));

	return entry.kind === "user" ? (
		<InputHistory key={entry.id} prompt={entry.text} />
	) : (
		<Box key={entry.id} flexDirection="column" marginBottom={1}>
			{entry.kind === "error" && <Text bold color={"red"}>
				{entry.kind}
			</Text>}
			{entry.kind === "tool" ? (
				<Box flexDirection="column">
					<Text bold color="white">{firstLine}</Text>

					{firstOutputLine !== undefined && (
						<Box paddingLeft={2} flexDirection="column">
							<Text dimColor wrap="truncate">
								{firstOutputLine}
							</Text>

							{remaining > 0 && (
								<Text dimColor>+{remaining} lines</Text>
							)}
						</Box>
					)}
				</Box>
			) : entry.kind === "assistant" && !entry.pending ? (
				<Markdown text={entry.text} />
			) : (
				<Text color={entry.kind === "warning" ? "yellow" : undefined}>
					{entry.text}
				</Text>
			)}
		</Box>
	);
}

function restoreMessage(messages: Message[]) {
	const entries: ChatEntry[] = []

	for (const message of messages) {
		if (message.role === "user") {
			entries.push({ id: crypto.randomUUID(), kind: "user", text: message.content })
		} else if (message.role === "assistant") {
			// join all assistant content block that is type text. we dont want tool call and results
			const text = message.content.filter(c => c.type == "text").map(b => b.text).join("");
			if (text) {
				entries.push({ id: crypto.randomUUID(), kind: "assistant", text: text })
			}
		} else {
			entries.push({
				id: crypto.randomUUID(), kind: "tool", text:
					`${message.toolName}: ` +
					`${message.isCancelled ? "cancelled" : message.isError ? "failed" : "done"}\n` +
					message.content,
			})
		}
	}
	return entries
}

type AppProps = {
	initialSession?: SessionStore
}

export default function App({ initialSession }: AppProps) {
	const { exit } = useApp();
	const { stdout } = useStdout();
	const [terminalWidth, setTerminalWidth] = useState(stdout.columns || 80);
	useEffect(() => {
		const resize = () => setTerminalWidth(stdout.columns || 80);
		stdout.on("resize", resize);
		return () => { stdout.off("resize", resize); };
	}, [stdout]);
	const [currentModel, setCurrentModel] = useState(() => initialSession?.header.model ?? "qwen/qwen3.8-27b");
	const [session, setSession] = useState(() => initialSession ?? SessionStore.create(process.cwd(), "nvidia", currentModel, DEFAULT_SYSTEM_PROMPT))
	const [entries, setEntries] = useState<ChatEntry[]>(() => restoreMessage(session.getMessages()));
	const [loginOpen, setLoginOpen] = useState(false);
	const [loginProvider, setLoginProvider] = useState("openrouter")
	const [isRunning, setIsRunning] = useState(false);
	const [approval, setApproval] = useState<ApprovalRequest | null>(null);

	// Model history includes structured tool calls and results, unlike display entries.
	const activeController = useRef<AbortController | null>(null);
	const running = useRef(false);

	function addEntry(kind: entryKind, text: string, pending = false) {
		const id = crypto.randomUUID();
		setEntries(previous => [...previous, { id, kind, text, pending }]);
		return id;
	}

	function updateEntry(id: string, text: string, pending = false) {
		setEntries(previous => previous.map(entry =>
			entry.id === id ? { ...entry, text, pending } : entry,
		));
	}

	async function handleSubmit(prompt: string) { // on input prompt submit run this handler
		const text = prompt.trim();
		if (!text || running.current) return; // if the prompt is somehow empty or currently the loop is running. dont let user submit another

		// create the controller only when prompt it submitted
		const controller = new AbortController();
		activeController.current = controller;
		// The ref prevents a second submission before React renders the busy state.
		running.current = true;
		setIsRunning(true);
		// add entry ouf user sent the prompt on submit
		addEntry("user", text);

		// Commit only a successful run, avoiding incomplete tool calls after errors.
		// example on first user prompt this will be
		// {role: "user", content: "prompt from user"}
		let assistantId: string | undefined;
		let assistantText = "";
		const toolEntries = new Map<string, string>();

		try {
			session.repairInterruptedTools()

			// on every user input submit. if any @src/ then attach those at prompt end
			const content = await attachReferences(
				text,
				controller.signal,
			);

			session.appendMessage({
				role: "user",
				content,
			});
			const nextMessages = session.getContextMessages()

			await loadProviderApiKey(session.header.provider);

			await runLoop({
				provider: getProvider(session.header.provider),
				signal: controller.signal,
				model: currentModel,
				...(session.header.system !== undefined
					? { system: session.header.system }
					: {}),
				tools: TOOLS,
				messages: nextMessages, // the loop directly push the tool call assistant messages. directly this nextMessages array
				approveTool(call) {
					const command = call.arguments.command;

					if (typeof command !== "string") {
						return Promise.resolve(false);
					}

					return new Promise<boolean>((resolve) => {
						let settled = false;

						function finish(approved: boolean) {
							if (settled) return;
							settled = true;

							controller.signal.removeEventListener("abort", cancel);
							setApproval(null);
							resolve(approved);
						}

						function cancel() {
							finish(false);
						}

						controller.signal.addEventListener("abort", cancel, {
							once: true,
						});

						setApproval({
							command,
							resolve: finish,
						});

						if (controller.signal.aborted) {
							cancel();
						}
					});
				},
				onEvent(event) {
					if (event.type === "message") {
						session.appendMessage(event.message);
						return;
					}
					if (event.type === "text_delta") {
						assistantText += event.text; // llm assistant sent back some text
						// every single run assistantId is added to entries. and on every agent event on same run updates the assistantText
						if (assistantId === undefined) {
							assistantId = addEntry("assistant", assistantText, true);
						} else {
							updateEntry(assistantId, assistantText, true);
						}
					} else if (event.type === "turn_end") {
						const finalText = event.message.content // on turn end of llm response join all the text
							.filter(block => block.type === "text")
							.map(block => block.text)
							.join("");

						if (assistantId !== undefined) {
							updateEntry(assistantId, finalText);
						} else if (finalText) {
							addEntry("assistant", finalText);
						}

						// A model turn can end before tools run; the agent is still busy.
						assistantId = undefined;
						assistantText = "";
					} else if (event.type === "tool_start") { // some tool was called
						const id = addEntry("tool", `${event.call.name}: running...`, true);
						toolEntries.set(event.call.id, id);
					} else if (event.type === "tool_end") { // tool calling ended
						// get the particular tool call that was in running phase. to update its entry with status
						const id = toolEntries.get(event.call.id);
						if (id !== undefined) {
							const status = event.isCancelled ? "cancelled" : event.isError ? "failed" : "done";
							updateEntry(id, `${event.call.name}: ${status}\n${event.result}`);
						}
					}
				},
				contextWindow: session.getContextWindow(),
				reservedOutputTokens: session.header.provider == "ollama" ? 2048 : 16192,
				compactContext: async (messages) => {
					// Budget reached
					// → loop calls compactContext(messages)
					// → summarize older history
					// → save compaction record
					// → return rebuilt context
					// → loop checks its size and continues
					const id = addEntry("info", "compacting Conversation...", true)
					try {
						// execute summarization
						const result = await summarizeConversation(
							messages,
							session.header.provider,
							currentModel,
							controller.signal,
						);

						controller.signal.throwIfAborted();

						if (!result.compacted || !result.firstKeptMessage) {
							updateEntry(id, "No older messages could be compacted.");
							return null;
						}

						// add the summarization to session
						session.appendCompaction(
							result.summary,
							result.firstKeptMessage,
						);

						updateEntry(id, "Conversation compacted.");
						return session.getContextMessages();
					} catch (error) {
						updateEntry(id, "Compaction did not complete.");
						throw error;
					}
				}

			});

			// if runLoop throws erros then this assign is skipped . keeping only previous history before this loop run. and error is showed in tui
		} catch (error) {
			if (controller.signal.aborted) {
				addEntry("error", "Run aborted")
			} else {
				addEntry("error", error instanceof Error ? error.message : String(error));

			}
		} finally {
			// Freeze partial responses too, so errors/cancellation don't leave live history.
			setEntries(previous => previous.map(entry => {
				if (!entry.pending) return entry;
				const text = entry.kind === "tool"
					? entry.text.replace("running...", controller.signal.aborted ? "cancelled" : "failed")
					: entry.text;
				return { ...entry, text, pending: false };
			}));
			activeController.current = null; // finally after loop function empty the  controller again
			running.current = false;
			setIsRunning(false);
		}
	}

	const context = useMemo(() => ({
		exit,
		openLogin: (provider: string) => {
			setLoginProvider(provider);
			setLoginOpen(true);
		},
		newSession: () => {
			if (running.current) return;
			// creates new session
			setSession(
				SessionStore.create(
					process.cwd(),
					session.header.provider,
					session.header.model,
					session.header.system,
				),
			);
			setEntries([])
		},
		selectModel: (provider: string, model: string) => {
			if (running.current) {
				addEntry("info", "Wait for the current run to finish.");
				return;
			}

			// if the session is not fresh. the selectModel command shoudnt run and show this warning
			if (session.getMessages().length > 0) {
				addEntry(
					"warning",
					"Model switching isn’t available during a conversation. Use /new, then /model to choose a different model.",
				);
				return;
			}
			setCurrentModel(model);

			setSession(
				SessionStore.create(
					process.cwd(),
					provider,
					model,
					session.header.system,
				),
			);
		},
		compactSession: async (): Promise<void> => {
			if (running.current) {
				addEntry("info", "Wait for the current run to finish.");
				return;
			}
			running.current = true;
			setIsRunning(true);
			try {
				session.repairInterruptedTools();
				await loadProviderApiKey(session.header.provider);

				const messages = session.getContextMessages();
				const before = estimateTokens(messages);

				const result = await summarizeConversation(
					messages,
					session.header.provider,
					session.header.model,
				);
				if (!result.compacted || !result.firstKeptMessage) {
					const status = "History is already short enough to leave alone.";
					addEntry("info", status);
					return;
				}

				session.appendCompaction(
					result.summary,
					result.firstKeptMessage,
				);

				const after = estimateTokens(session.getContextMessages());

				const saved = before > 0 ? Math.round(((before - after) / before) * 100) : 0;

				const change = saved >= 0
					? `${saved}% smaller`
					: `${Math.abs(saved)}% larger`;

				const status =
					`Conversation compacted.\n` +
					`~${before} → ~${after} tokens (${change})`;

				addEntry("info", status);

			} catch (error) {
				const message =
					error instanceof Error ? error.message : String(error);
				addEntry("error", message);
			} finally {
				running.current = false;
				setIsRunning(false);
			}
		},
	}), [exit, currentModel, session]);

	async function handleLoginSubmit(apiKey: string) {
		const key = apiKey.trim();
		if (!key) return;

		try {
			await saveApiKey(key, loginProvider);
			setLoginOpen(false);
			addEntry("info", `API key saved for ${loginProvider}.`);
		} catch {
			addEntry("error", "Could not save the API key.");
		}
	}

	function handleAbort() {
		activeController.current?.abort();
	}

	// Only the completed prefix can be printed permanently, preserving message order.
	const firstPending = entries.findIndex(entry => entry.pending);
	const boundary = firstPending === -1 ? entries.length : firstPending;
	const completedEntries = entries.slice(0, boundary);
	const liveEntries = entries.slice(boundary);

	return (
		<Box flexDirection="column">
			<Static key={session.header.id} style={{ width: terminalWidth }} items={[null, ...completedEntries]}>
				{entry => entry === null ? (
					<Box key="banner" marginLeft={1}>
						<BigText text="Rio" font="tiny" colors={["gray"]} />
					</Box>
				) : renderEntry(entry)}
			</Static>
			{liveEntries.map(renderEntry)}
			{isRunning && <Text dimColor>Working...</Text>}
			{approval ? (
				<ApprovalPrompt
					command={approval.command}
					onAnswer={approved => approval.resolve(approved)}
					onAbort={handleAbort}
				/>
			) : loginOpen ? (
				<LoginPrompt
					onSubmit={handleLoginSubmit}
					onCancel={() => setLoginOpen(false)}
				/>
			) : (
				<InputPrompt
					onAbort={handleAbort}
					context={context}
					currentModel={currentModel}
					onSubmit={handleSubmit}
					isRunning={isRunning}
				/>
			)}
		</Box >
	);
}
