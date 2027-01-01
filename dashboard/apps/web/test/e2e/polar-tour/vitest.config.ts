import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * The Polar screen tour, on its own, the way the Polar Code browser test is run
 * (../polar-code/vitest.config.ts): against a dashboard that is already up,
 * one file at a time, in the order written.
 */
export default defineConfig({
    resolve: {
        alias: { "@": fileURLToPath(new URL("../../../src", import.meta.url)) }
    },
    test: {
        root: import.meta.dirname,
        include: ["*.e2e.ts", "seed.setup.ts"],
        fileParallelism: false,
        sequence: { concurrent: false },
        testTimeout: 300_000,
        hookTimeout: 180_000,
        reporters: ["default"]
    }
});
