import { LOGIN_OPTIONS } from "./login.js";
import { MODEL_OPTIONS } from "./models.js";
import { Command, CommandContext } from "./types.js";

export function allcommands(ctx: CommandContext): Command[] { // so we get all the commands in ui with this function
	// and while getting pass all the context and function required by those commands to run.
	return [
		{
			name: "/model",
			description: "Select model provider",
			action: {
				kind: "submenu",
				options: MODEL_OPTIONS,
				onSelect: (value) => {
					const selected = MODEL_OPTIONS.find(option => option.value === value);

					if (selected) {
						ctx.selectModel(selected.provider, selected.model);
					}
				},
			}
		},
		{
			name: "/login",
			description: "Configure provider",
			action: {
				kind: "submenu",
				options: LOGIN_OPTIONS,
				onSelect: (provider) => ctx.openLogin(provider)
			}
		},
		{
			name: "/quit",
			description: "Exit the session",
			action: {
				kind: "run",
				run: () => ctx.exit()
			}
		},
		{
			name: "/session",
			description: "Current session info",
		},
		{
			name: "/new",
			description: "Start a new session", // start a new session with random id. save it to particular date and time folder nested
			action: {
				kind: "run",
				run: () => ctx.newSession()
			}
		},
		{
			name: "/settings",
			description: "change settings",
		},
		{
			name: "/compact",
			description: "Summarize conversation or Session",
			action: {
				kind: "run",
				run: () => ctx.compactSession()
			}
		}

	]
}

