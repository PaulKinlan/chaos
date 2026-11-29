import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig({
  test: {
    include: ["test/**/*.test.ts"],
    fileParallelism: false,
    poolOptions: {
      workers: {
        isolatedStorage: false,
        wrangler: {
          configPath: "./wrangler.jsonc",
        },
        miniflare: {
          compatibilityDate: "2025-06-17",
          compatibilityFlags: ["nodejs_compat"],
          bindings: {
            CHAOS_ADMIN_KEY: "test-admin-secret",
            CHAOS_EMAIL_DOMAIN: "relay.chaos.test",
            CHAOS_ENCRYPTION_KEY: "test-encryption-key-for-vitest",
          },
        },
      },
    },
  },
});
