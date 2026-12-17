import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "tf2-update-scraper",
		compatibilityDate: "2026-04-25",
		compatibilityFlags: [
			"nodejs_compat",
		],
		entrypoint: "src/index.ts",
		observability: {
			enabled: false,
		},
		triggers: [
			triggers.scheduled({
				schedule: "*/5 * * * *",
			}),
		],
		env: {
			DISCORD_WEBHOOK_1: bindings.secret(),
			TF2_UPDATE: bindings.kv({
				id: "389cca4dd960483cbc91d7d5bdca4935",
			}),
		},
	},
});
