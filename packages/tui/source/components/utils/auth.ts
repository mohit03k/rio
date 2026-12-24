import { writeFile, readFile, mkdir } from 'node:fs/promises'
import { homedir } from "node:os"
import { join } from "node:path"

const CONFIG_DIR = join(homedir(), '.rio') // homedir gets the /home/cell path
const AUTH_PATH = join(CONFIG_DIR, 'auth.json') // home/cell/.rio/auth.json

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
