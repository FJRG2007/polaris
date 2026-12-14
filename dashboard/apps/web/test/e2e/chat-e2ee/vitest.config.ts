import { join } from "node:path";
import { defineConfig } from "vitest/config";

/**
 * The sealed chat browser test, on its own: none of the unit suite's setup
 * files, one file, one test at a time. It drives a dashboard that is already
 * running (E2E_BASE_URL) and seeded (seed.mjs); see
 * .github/workflows/chat-e2ee-e2e.yml.
 */
export default defineConfig({
    resolve: { alias: { "@": join(import.meta.dirname, "../../../src") } },
    test: {
        root: import.meta.dirname,
        include: ["*.e2e.ts"],
        fileParallelism: false,
        sequence: { concurrent: false },
        testTimeout: 300_000,
        hookTimeout: 120_000,
        reporters: ["default"]
    }
});
