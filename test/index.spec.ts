import {
	createExecutionContext,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import worker from "../src/index";

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

function rssResponse(items: Array<{ title: string; link: string; guid?: string; description: string; pubDate?: string }>) {
	const itemsXml = items
		.map((item) => {
			const guidXml = item.guid ? `<guid isPermaLink="true">${item.guid}</guid>` : "";
			const pubDateXml = item.pubDate ? `<pubDate>${item.pubDate}</pubDate>` : "";
			return `<item><title>${item.title}</title><link>${item.link}</link>${guidXml}${pubDateXml}<description>${item.description}</description></item>`;
		})
		.join("");

	return new Response(`<rss version="2.0"><channel>${itemsXml}</channel></rss>`);
}

function mockUpdateFetch(
	version: number,
	note: { title?: string; link?: string; guid?: string; description?: string; pubDate?: string } = {},
) {
	return vi.fn()
		.mockResolvedValueOnce(Response.json({ response: { required_version: version, up_to_date: false } }))
		.mockResolvedValueOnce(rssResponse([{
			title: note.title ?? "TF2 Update",
			link: note.link ?? `https://example.com/update-${version}`,
			guid: note.guid,
			description: note.description ?? "Patch notes",
			pubDate: note.pubDate,
		}]))
		.mockResolvedValueOnce(new Response(null, { status: 204 }));
}

async function runWorkerFetch() {
	const request = new IncomingRequest("https://example.com");
	const ctx = createExecutionContext();
	const response = await worker.fetch(request, env, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}

beforeEach(async () => {
	await Promise.all([
		env.TF2_UPDATE.delete("VERSION"),
		env.TF2_UPDATE.delete("LAST_NOTE_ID"),
		env.TF2_UPDATE.delete("PENDING_UPDATE"),
	]);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("tf2 update worker", () => {
	it("responds true if no kvp was present", async () => {
		const fetchMock = mockUpdateFetch(1, { link: "https://example.com/update" });

		vi.stubGlobal("fetch", fetchMock);

		const response = await runWorkerFetch();
		const data = await response.json();

		expect(data).toMatchInlineSnapshot({ update: true }, `
			{
			  "update": true,
			}
		`);

		expect(fetchMock).toHaveBeenCalledTimes(3);
		expect(fetchMock).toHaveBeenLastCalledWith(
			"https://example.com/webhook?with_components=true",
			expect.objectContaining({ method: "POST" }),
		);

		expect(await env.TF2_UPDATE.get("VERSION")).toBe("1");
		expect(await env.TF2_UPDATE.get("LAST_NOTE_ID")).toBe("https://example.com/update");
	});

	it("responds false when no new version is available", async () => {
		await env.TF2_UPDATE.put("VERSION", "1");
		await env.TF2_UPDATE.put("LAST_NOTE_ID", "https://example.com/update-1");

		const fetchMock = vi.fn().mockResolvedValue(
			Response.json({ response: { up_to_date: true } }),
		);

		vi.stubGlobal("fetch", fetchMock);

		const response = await runWorkerFetch();
		const data = await response.json();

		expect(data).toMatchInlineSnapshot({ update: false }, `
			{
			  "update": false,
			}
		`);

		expect(fetchMock).toHaveBeenCalledOnce();
		expect(await env.TF2_UPDATE.get("VERSION")).toBe("1");
	});

	it("seeds LAST_NOTE_ID when existing KV has VERSION but no LAST_NOTE_ID", async () => {
		await env.TF2_UPDATE.put("VERSION", "1");

		const fetchMock = vi.fn()
			.mockResolvedValueOnce(Response.json({ response: { up_to_date: true } }))
			.mockResolvedValueOnce(rssResponse([{
				title: "Team Fortress 2 Update Released",
				link: "https://www.teamfortress.com/post.php?id=299505",
				guid: "https://www.teamfortress.com/post.php?id=299505",
				description: "Old notes",
			}]));

		vi.stubGlobal("fetch", fetchMock);

		const response = await runWorkerFetch();
		expect(await response.json()).toEqual({ update: false });

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(await env.TF2_UPDATE.get("LAST_NOTE_ID")).toBe("https://www.teamfortress.com/post.php?id=299505");
	});

	it("responds true when new version is available with fresh patch notes", async () => {
		await env.TF2_UPDATE.put("VERSION", "1");
		await env.TF2_UPDATE.put("LAST_NOTE_ID", "https://example.com/update-1");

		const fetchMock = mockUpdateFetch(2, { link: "https://example.com/update-2" });

		vi.stubGlobal("fetch", fetchMock);

		const response = await runWorkerFetch();
		const data = await response.json();

		expect(data).toMatchInlineSnapshot({ update: true }, `
			{
			  "update": true,
			}
		`);

		expect(fetchMock).toHaveBeenCalledTimes(3);
		expect(fetchMock).toHaveBeenLastCalledWith(
			"https://example.com/webhook?with_components=true",
			expect.objectContaining({ method: "POST" }),
		);
		expect(await env.TF2_UPDATE.get("VERSION")).toBe("2");
		expect(await env.TF2_UPDATE.get("LAST_NOTE_ID")).toBe("https://example.com/update-2");
	});

	it("waits and retries when RSS still has previous update notes, then sends once new notes appear", async () => {
		await env.TF2_UPDATE.put("VERSION", "1");
		await env.TF2_UPDATE.put("LAST_NOTE_ID", "https://www.teamfortress.com/post.php?id=100");

		// First run: Steam reports version 2, but RSS still only has post 100
		const staleFetchMock = vi.fn()
			.mockResolvedValueOnce(Response.json({ response: { required_version: 2, up_to_date: false } }))
			.mockResolvedValueOnce(rssResponse([{
				title: "Team Fortress 2 Update Released",
				link: "https://www.teamfortress.com/post.php?id=100",
				guid: "https://www.teamfortress.com/post.php?id=100",
				description: "Previous update notes",
			}]));

		vi.stubGlobal("fetch", staleFetchMock);

		const firstResponse = await runWorkerFetch();
		expect(await firstResponse.json()).toEqual({ update: true });

		// Webhook must NOT have been called; VERSION must stay at 1; PENDING_UPDATE must be saved
		expect(staleFetchMock).toHaveBeenCalledTimes(2);
		expect(await env.TF2_UPDATE.get("VERSION")).toBe("1");
		const pending = JSON.parse((await env.TF2_UPDATE.get("PENDING_UPDATE"))!);
		expect(pending.version).toBe("2");

		// Next cron run: RSS now has post 101
		const freshFetchMock = vi.fn()
			.mockResolvedValueOnce(Response.json({ response: { required_version: 2, up_to_date: false } }))
			.mockResolvedValueOnce(rssResponse([{
				title: "Team Fortress 2 Update Released",
				link: "https://www.teamfortress.com/post.php?id=101",
				guid: "https://www.teamfortress.com/post.php?id=101",
				description: "Brand new patch notes",
			}]))
			.mockResolvedValueOnce(new Response(null, { status: 204 }));

		vi.stubGlobal("fetch", freshFetchMock);

		const secondResponse = await runWorkerFetch();
		expect(await secondResponse.json()).toEqual({ update: true });

		expect(freshFetchMock).toHaveBeenCalledTimes(3);
		const webhookBody = JSON.parse(freshFetchMock.mock.calls[2][1].body);
		expect(webhookBody.components[0].components[2].content).toContain("Brand new patch notes");

		expect(await env.TF2_UPDATE.get("VERSION")).toBe("2");
		expect(await env.TF2_UPDATE.get("LAST_NOTE_ID")).toBe("https://www.teamfortress.com/post.php?id=101");
		expect(await env.TF2_UPDATE.get("PENDING_UPDATE")).toBeNull();
	});

	it("ignores stale RSS entries whose pubDate is much older than detection time", async () => {
		await env.TF2_UPDATE.put("VERSION", "1");

		const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000).toUTCString();
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(Response.json({ response: { required_version: 2, up_to_date: false } }))
			.mockResolvedValueOnce(rssResponse([{
				title: "Team Fortress 2 Update Released",
				link: "https://www.teamfortress.com/post.php?id=99",
				guid: "https://www.teamfortress.com/post.php?id=99",
				pubDate: twoDaysAgo,
				description: "Two day old patch notes",
			}]));

		vi.stubGlobal("fetch", fetchMock);

		await runWorkerFetch();

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(await env.TF2_UPDATE.get("VERSION")).toBe("1");
		expect(await env.TF2_UPDATE.get("PENDING_UPDATE")).not.toBeNull();
	});

	it("ignores non-update blog posts mixed into the RSS feed", async () => {
		await env.TF2_UPDATE.put("VERSION", "1");
		await env.TF2_UPDATE.put("LAST_NOTE_ID", "https://www.teamfortress.com/post.php?id=100");

		const fetchMock = vi.fn()
			.mockResolvedValueOnce(Response.json({ response: { required_version: 2, up_to_date: false } }))
			.mockResolvedValueOnce(rssResponse([
				{
					title: "Jump Fortress Jump4Charity",
					link: "https://www.teamfortress.com/post.php?id=105",
					guid: "https://www.teamfortress.com/post.php?id=105",
					description: "Community charity event",
				},
				{
					title: "Team Fortress 2 Update Released",
					link: "https://www.teamfortress.com/post.php?id=100",
					guid: "https://www.teamfortress.com/post.php?id=100",
					description: "Old patch notes",
				},
			]));

		vi.stubGlobal("fetch", fetchMock);

		await runWorkerFetch();

		// Should skip the charity post, match post 100 as stale, and not send a webhook
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(await env.TF2_UPDATE.get("VERSION")).toBe("1");
	});

	it("sends a fallback webhook without stale patch notes after waiting past the timeout", async () => {
		await env.TF2_UPDATE.put("VERSION", "1");
		await env.TF2_UPDATE.put("LAST_NOTE_ID", "https://www.teamfortress.com/post.php?id=100");
		await env.TF2_UPDATE.put(
			"PENDING_UPDATE",
			JSON.stringify({ version: "2", detectedAt: Date.now() - 31 * 60 * 1000 }),
		);

		const fetchMock = vi.fn()
			.mockResolvedValueOnce(Response.json({ response: { required_version: 2, up_to_date: false } }))
			.mockResolvedValueOnce(rssResponse([{
				title: "Team Fortress 2 Update Released",
				link: "https://www.teamfortress.com/post.php?id=100",
				guid: "https://www.teamfortress.com/post.php?id=100",
				description: "Old patch notes",
			}]))
			.mockResolvedValueOnce(new Response(null, { status: 204 }));

		vi.stubGlobal("fetch", fetchMock);

		await runWorkerFetch();

		expect(fetchMock).toHaveBeenCalledTimes(3);
		const webhookBody = JSON.parse(fetchMock.mock.calls[2][1].body);
		const content: string = webhookBody.components[0].components[2].content;
		expect(content).toContain("version 2");
		expect(content).not.toContain("Old patch notes");

		expect(await env.TF2_UPDATE.get("VERSION")).toBe("2");
		expect(await env.TF2_UPDATE.get("LAST_NOTE_ID")).toBe("https://www.teamfortress.com/post.php?id=100");
		expect(await env.TF2_UPDATE.get("PENDING_UPDATE")).toBeNull();
	});

	it("retries on next run when RSS feed returns an error", async () => {
		await env.TF2_UPDATE.put("VERSION", "1");
		await env.TF2_UPDATE.put("LAST_NOTE_ID", "https://www.teamfortress.com/post.php?id=100");

		const fetchMock = vi.fn()
			.mockResolvedValueOnce(Response.json({ response: { required_version: 2, up_to_date: false } }))
			.mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }));

		vi.stubGlobal("fetch", fetchMock);

		await runWorkerFetch();

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(await env.TF2_UPDATE.get("VERSION")).toBe("1");
		expect(await env.TF2_UPDATE.get("PENDING_UPDATE")).not.toBeNull();
	});

	it("does not advance VERSION when Discord webhook fails", async () => {
		await env.TF2_UPDATE.put("VERSION", "1");
		await env.TF2_UPDATE.put("LAST_NOTE_ID", "https://www.teamfortress.com/post.php?id=100");

		const fetchMock = vi.fn()
			.mockResolvedValueOnce(Response.json({ response: { required_version: 2, up_to_date: false } }))
			.mockResolvedValueOnce(rssResponse([{
				title: "Team Fortress 2 Update Released",
				link: "https://www.teamfortress.com/post.php?id=101",
				guid: "https://www.teamfortress.com/post.php?id=101",
				description: "Fresh notes",
			}]))
			.mockResolvedValueOnce(new Response("Discord error", { status: 500 }));

		vi.stubGlobal("fetch", fetchMock);

		await runWorkerFetch();

		expect(fetchMock).toHaveBeenCalledTimes(3);
		expect(await env.TF2_UPDATE.get("VERSION")).toBe("1");
		expect(await env.TF2_UPDATE.get("LAST_NOTE_ID")).toBe("https://www.teamfortress.com/post.php?id=100");
		expect(await env.TF2_UPDATE.get("PENDING_UPDATE")).not.toBeNull();
	});
});
