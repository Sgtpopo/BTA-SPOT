import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
	worker: {
		name: "bta-spot",
		compatibilityDate: "2026-11-27",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint,
		assets: {
			notFoundHandling: "none",
			runWorkerFirst: [
				"/",
				"/portal.html",
				"/portal",
				"/portal/",
				"/app.html",
				"/app",
				"/api/*",
			],
		},
		observability: {
			enabled: true,
			logs: {
				enabled: true,
				persist: true,
				headSamplingRate: 1,
			},
			traces: {
				enabled: true,
				persist: true,
				headSamplingRate: 0.1,
			},
		},
		env: {
			DB: bindings.d1({
				name: "bta-spot-db",
				id: "50c9ac9c-2a7b-45ee-8586-8366da775aaf",
			}),
			AI: mode === "test" ? false : bindings.ai(),
			ASSETS: bindings.assets(),
		},
	},
}));
