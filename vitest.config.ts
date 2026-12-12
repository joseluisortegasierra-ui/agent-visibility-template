import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import worker from "./wrangler.legacy.json";

export default defineConfig({
  plugins: [
    cloudflareTest({
      main: worker.main,
      miniflare: {
        compatibilityDate: worker.compatibility_date,
        kvNamespaces: ["VISIBILITY_CACHE"],
        bindings: { ...worker.vars, ADMIN_TOKEN: "test-token" },
      },
    }),
  ],
  test: { include: ["test/index.test.ts", "test/enrichment-budget.test.ts"], testTimeout: 60000 },
});

