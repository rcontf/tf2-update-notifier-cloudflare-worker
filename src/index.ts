import { env } from "cloudflare:workers";
import { getLatestPatchNotes } from "./notes";
import type { PatchNotes, PendingUpdate, SteamUpToDateResponse } from "./types";

const STEAM_API_URL = "https://api.steampowered.com/ISteamApps/UpToDateCheck/v1?appid=440";
const KV_VERSION_KEY = "VERSION";
const KV_LAST_NOTE_ID_KEY = "LAST_NOTE_ID";
const KV_PENDING_UPDATE_KEY = "PENDING_UPDATE";

// Wait up to 30 minutes (6 cron runs) for Valve to publish RSS patch notes before sending a fallback notification
const MAX_NOTES_WAIT_MS = 30 * 60 * 1000;
// Allow RSS pubDate to precede detection by up to 1 hour (covers cron interval and minor pre-publishing)
const NOTE_PUBDATE_TOLERANCE_MS = 60 * 60 * 1000;

const JSON_HEADERS = { "Content-Type": "application/json" } as const;

export default {
	async fetch(_, _1, ctx): Promise<Response> {
		const hasUpdate = await testForUpdate(ctx);

		return Response.json({ update: hasUpdate }, { headers: JSON_HEADERS });
	},
	async scheduled(_, _1, ctx) {
		await testForUpdate(ctx);
	}
} satisfies ExportedHandler<Env>;

async function getPendingUpdate(): Promise<PendingUpdate | null> {
	const raw = await env.TF2_UPDATE.get(KV_PENDING_UPDATE_KEY);
	if (raw == null) {
		return null;
	}

	try {
		const parsed = JSON.parse(raw) as Partial<PendingUpdate>;
		if (typeof parsed.version === "string" && typeof parsed.detectedAt === "number") {
			return { version: parsed.version, detectedAt: parsed.detectedAt };
		}
	} catch {
		// Ignore malformed state
	}

	return null;
}

function areNotesFresh(
	notes: PatchNotes,
	lastNoteId: string | null,
	detectedAt: number,
	isInitialRun: boolean,
): boolean {
	if (lastNoteId != null && notes.id != null && notes.id === lastNoteId) {
		return false;
	}

	if (
		!isInitialRun &&
		notes.pubDate != null &&
		notes.pubDate.getTime() < detectedAt - NOTE_PUBDATE_TOLERANCE_MS
	) {
		return false;
	}

	return true;
}

async function sendWebhook(notes: Pick<PatchNotes, "title" | "link" | "markdown">): Promise<boolean> {
	if (!env.DISCORD_WEBHOOK_1) {
		console.info("No discord webhook configured");
		return true;
	}

	const discordWebhookUrl = `${env.DISCORD_WEBHOOK_1}?with_components=true`;
	const content = notes.markdown.length > 3997
		? `${notes.markdown.substring(0, 3997)}...`
		: notes.markdown;

	const formBody = {
		flags: 32768,
		components: [
			{
				type: 17,
				accent_color: 13595446,
				components: [
					{ type: 10, content: `# [${notes.title}](${notes.link})` },
					{ type: 14, spacing: 1, divider: true },
					{ type: 10, content }
				]
			}
		]
	};

	const res = await fetch(discordWebhookUrl, {
		body: JSON.stringify(formBody),
		method: "POST",
		headers: JSON_HEADERS,
	});

	if (!res.ok) {
		console.warn({ message: "failed to send webhook", statusCode: res.status, details: await res.text() });
		return false;
	}

	return true;
}

async function handleNewUpdate(
	newVersion: string,
	lastNoteId: string | null,
	isInitialRun: boolean,
): Promise<void> {
	const now = Date.now();
	const existingPending = await getPendingUpdate();
	const detectedAt = existingPending?.version === newVersion
		? existingPending.detectedAt
		: now;

	const notes = await getLatestPatchNotes();

	if (notes != null && areNotesFresh(notes, lastNoteId, detectedAt, isInitialRun)) {
		const sent = await sendWebhook(notes);
		if (!sent) {
			if (existingPending?.version !== newVersion) {
				await env.TF2_UPDATE.put(
					KV_PENDING_UPDATE_KEY,
					JSON.stringify({ version: newVersion, detectedAt } satisfies PendingUpdate),
				);
			}
			return;
		}

		const writes: Promise<void>[] = [
			env.TF2_UPDATE.put(KV_VERSION_KEY, newVersion),
		];
		if (notes.id != null) {
			writes.push(env.TF2_UPDATE.put(KV_LAST_NOTE_ID_KEY, notes.id));
		}
		if (existingPending != null) {
			writes.push(env.TF2_UPDATE.delete(KV_PENDING_UPDATE_KEY));
		}
		await Promise.all(writes);
		return;
	}

	// Patch notes still aren't ready; send a fallback notice once we've waited long enough
	if (now - detectedAt >= MAX_NOTES_WAIT_MS) {
		console.warn({
			message: "Timed out waiting for patch notes; sending fallback notification",
			version: newVersion,
		});

		const sent = await sendWebhook({
			title: "Team Fortress 2 Update Released",
			link: "https://www.teamfortress.com/",
			markdown: `A new Team Fortress 2 update (version ${newVersion}) was released, but patch notes are not available yet.`,
		});

		if (!sent) {
			return;
		}

		await Promise.all([
			env.TF2_UPDATE.put(KV_VERSION_KEY, newVersion),
			env.TF2_UPDATE.delete(KV_PENDING_UPDATE_KEY),
		]);
		return;
	}

	if (existingPending?.version !== newVersion) {
		await env.TF2_UPDATE.put(
			KV_PENDING_UPDATE_KEY,
			JSON.stringify({ version: newVersion, detectedAt } satisfies PendingUpdate),
		);
	}

	console.info({
		message: "New TF2 update detected, waiting for patch notes to appear in RSS feed",
		version: newVersion,
	});
}

async function seedLastNoteIdIfMissing(): Promise<void> {
	const notes = await getLatestPatchNotes();
	if (notes?.id != null) {
		await env.TF2_UPDATE.put(KV_LAST_NOTE_ID_KEY, notes.id);
	}
}

async function testForUpdate(ctx: ExecutionContext): Promise<boolean> {
	const [kvVersion, lastNoteId] = await Promise.all([
		env.TF2_UPDATE.get(KV_VERSION_KEY),
		env.TF2_UPDATE.get(KV_LAST_NOTE_ID_KEY),
	]);

	const currentVersion = kvVersion ?? "0";

	const resFromTf2Api = await fetch(`${STEAM_API_URL}&version=${currentVersion}`, { headers: JSON_HEADERS });

	// If no response from steam, treat this as no new updates
	if (!resFromTf2Api.ok) {
		console.error({ message: "Failed to get response from Steam", statusCode: resFromTf2Api.status });
		return false;
	}

	const { response } = (await resFromTf2Api.json()) as SteamUpToDateResponse;

	if (!response.up_to_date && response.required_version != null) {
		const newVersion = String(response.required_version);
		ctx.waitUntil(handleNewUpdate(newVersion, lastNoteId, kvVersion == null));
		return true;
	}

	// Seed LAST_NOTE_ID on existing deployments that already have VERSION in KV
	if (kvVersion != null && lastNoteId == null) {
		ctx.waitUntil(seedLastNoteIdIfMissing());
	}

	return false;
}
