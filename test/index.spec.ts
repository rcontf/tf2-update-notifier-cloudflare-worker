import {
	createExecutionContext,
	waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, it, expect, vi, afterEach } from "vitest";
import worker from "../src/index";

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

function mockUpdateFetch(version: number) {
	return vi.fn()
		.mockResolvedValueOnce(Response.json({ response: { required_version: version, up_to_date: false } }))
		.mockResolvedValueOnce(new Response('<rss version="2.0"><channel><item><title>TF2 Update</title><link>https://example.com/update</link><description>Patch notes</description></item></channel></rss>'))
		.mockResolvedValueOnce(new Response(null, { status: 204 }));
}

afterEach(() => {
	vi.unstubAllGlobals()
})

describe("tf2 update worker", () => {
	it("responds true if no kvp was present", async () => {
		const fetchMock = mockUpdateFetch(1);

		vi.stubGlobal('fetch', fetchMock);

		const request = new IncomingRequest("https://example.com");

		const ctx = createExecutionContext();
		const response = await worker.fetch(request, env, ctx);

		await waitOnExecutionContext(ctx);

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

		const updateVersion = await env.TF2_UPDATE.get("VERSION");
		expect(updateVersion).toBe("1")
	});

	it("responds false when no new version is available", async () => {
		await env.TF2_UPDATE.put("VERSION", "1");

		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: () => Promise.resolve({ response: { up_to_date: true } })
		})

		vi.stubGlobal('fetch', fetchMock);

		const request = new IncomingRequest("https://example.com");

		const ctx = createExecutionContext();
		const response = await worker.fetch(request, env, ctx);

		await waitOnExecutionContext(ctx);

		const data = await response.json();

		expect(data).toMatchInlineSnapshot({ update: false }, `
			{
			  "update": false,
			}
		`);

		expect(fetchMock).toHaveBeenCalledOnce()

		const updateVersion = await env.TF2_UPDATE.get("VERSION");
		expect(updateVersion).toBe("1")

	});

	it("responds true when new version is available", async () => {
		await env.TF2_UPDATE.put("VERSION", "1");

		const fetchMock = mockUpdateFetch(2);

		vi.stubGlobal('fetch', fetchMock);

		const request = new IncomingRequest("https://example.com");

		const ctx = createExecutionContext();
		const response = await worker.fetch(request, env, ctx);

		await waitOnExecutionContext(ctx);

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
		const updateVersion = await env.TF2_UPDATE.get("VERSION");
		expect(updateVersion).toBe("2")
	});
});
