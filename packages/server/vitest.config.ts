import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: {
        configPath: "./wrangler.jsonc",
      },
      miniflare: {
        compatibilityDate: "2026-07-30",
        compatibilityFlags: ["nodejs_compat"],
        bindings: {
          CHAOS_ADMIN_KEY: "test-admin-secret",
          CHAOS_EMAIL_DOMAIN: "relay.chaos.test",
          CHAOS_ENCRYPTION_KEY: "test-encryption-key-for-vitest",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    fileParallelism: false,
  },
});
