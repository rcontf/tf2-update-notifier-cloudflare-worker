import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest({
			config: true,
			miniflare: {
				bindings: { DISCORD_WEBHOOK_1: "https://example.com/webhook" },
			},
		}),
	],

	test: {
		deps: {
			optimizer: {
				ssr: {
					enabled: true,
					include: ["node-html-markdown"],
				},
			},
		},
	},
});
