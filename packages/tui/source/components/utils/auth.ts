import { writeFile, readFile, mkdir } from 'node:fs/promises'
import { homedir } from "node:os"
import { join } from "node:path"

const CONFIG_DIR = join(homedir(), '.rio') // homedir gets the /home/cell path
const AUTH_PATH = join(CONFIG_DIR, 'auth.json') // home/cell/.rio/auth.json

const PROVIDER_ENV_VARS: Record<string, string> = {
	openrouter: "OPENROUTER_API",
	groq: "GROQ_API",
	nvidia: "NVIDIA_API",
	google: "GEMINI_API",
	anthropic: "CLAUDE_API",
};

export async function loadProviderApiKey(provider: string): Promise<void> {
	const variable = PROVIDER_ENV_VARS[provider];
	// Local providers such as Ollama don't need a key.
	if (!variable || process.env[variable]?.trim()) return;

	const key = (await loadApiKey(provider))?.trim();
	if (!key) {
		throw new Error(`Missing API key for ${provider}. Use /login or set ${variable}.`);
	}

	// Existing provider factories read their keys from process.env.
	process.env[variable] = key;
}

export async function saveApiKey(apiKey: string, provider: string = "openrouter") {
	let auth: Record<string, { type: "api_key"; key: string }> = {};

	try {
		const raw = await readFile(AUTH_PATH, "utf-8");
		// first pull and parse all the already stored api keys
		auth = JSON.parse(raw);
	} catch (error) {
		// A missing file is fine. Other errors should stop the save.
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			throw error;
		}
	}

	// now put the new provider api key in. record object. already existing provider will get replaced by new one
	auth[provider] = {
		type: "api_key",
		key: apiKey.trim(),
	};


	// mode means only me or my user can access or list or edit files in directory and no one else
	await mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
	await writeFile(AUTH_PATH, JSON.stringify(auth, null, 2), {
		mode: 0o600,
	});
}


/// this is called after login, when user has set the provider and its api key. and when opening tui. we fetch that provider from auth.json
/// and put that in this function
export async function loadApiKey(providerName: string = "openrouter"): Promise<string | null> {
	try {
		const raw = await readFile(AUTH_PATH, "utf-8");
		const auth = JSON.parse(raw);

		return auth[providerName]?.key ?? null;
	} catch {
		return null;
	}
}
