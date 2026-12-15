import { defineConfig } from "vitest/config";

/**
 * The notes browser test, on its own: none of the unit suite's setup files,
 * one file, its scenarios in the order written (each continues from the one
 * before). It drives a dashboard that is already running (E2E_BASE_URL) and
 * seeded (seed.mjs); see .github/workflows/notes-e2e.yml.
 */
export default defineConfig({
    test: {
        root: import.meta.dirname,
        include: ["*.e2e.ts"],
        fileParallelism: false,
        sequence: { concurrent: false },
        testTimeout: 180_000,
        hookTimeout: 120_000,
        reporters: ["default"]
    }
});
