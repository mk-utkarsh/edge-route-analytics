import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig({
	test: {
		poolOptions: {
			workers: {
				wrangler: { configPath: "./wrangler.jsonc" },
				miniflare: {
					// Test-only secret. The real one is set with `wrangler secret put API_SECRET`.
					bindings: { API_SECRET: "test-secret" },
				},
			},
		},
	},
});
