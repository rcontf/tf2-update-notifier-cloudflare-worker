import { parseFeed } from "htmlparser2";
import { NodeHtmlMarkdown } from "node-html-markdown";
import type { PatchNotes } from "./types";

const TF2_UPDATE_RSS_URL = "https://www.teamfortress.com/rss.xml";

export async function getLatestPatchNotes(): Promise<PatchNotes | null> {
	let fetchResponse: Response;
	try {
		fetchResponse = await fetch(TF2_UPDATE_RSS_URL);
	} catch (error) {
		console.error({ message: "Failed to fetch TF2 RSS feed", error: String(error) });
		return null;
	}

	if (!fetchResponse.ok) {
		console.error({ message: "TF2 RSS feed returned non-OK status", statusCode: fetchResponse.status });
		return null;
	}

	const feed = await fetchResponse.text();

	const xml = parseFeed(feed, { xmlMode: true });

	// Ignore community/event blog posts mixed into the same RSS feed
	const notes = xml?.items.find((item) => item.title != null && /update/i.test(item.title));

	const updateNotes = notes?.description;

	if (notes == null || updateNotes == null) {
		return null;
	}

	const markdown = NodeHtmlMarkdown.translate(updateNotes);
	const pubDate = notes.pubDate != null && !Number.isNaN(notes.pubDate.getTime())
		? notes.pubDate
		: null;

	return {
		id: notes.id ?? notes.link ?? null,
		title: notes.title ?? "Team Fortress 2 Update Released",
		link: notes.link ?? "https://www.teamfortress.com/",
		markdown,
		pubDate,
	};
}
