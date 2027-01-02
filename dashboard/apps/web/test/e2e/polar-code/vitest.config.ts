import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * The Polar Code browser test, on its own: none of the unit suite's setup
 * files, one file and one test at a time, in the order written (each scenario
 * continues the session the one before it opened). It drives a dashboard that
 * is already running (E2E_BASE_URL) with hostd and the session image beside it;
 * see .github/workflows/polar-code-e2e.yml.
 * switch.e2e and sessions-other.e2e each start sessions of their own. The `@/` alias is for seed.setup.ts,
 * which writes its rows through the app's own modules.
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
        testTimeout: 600_000,
        hookTimeout: 600_000,
        // Each test as it ends, so a step cut by its limit still says how far it got.
        reporters: ["verbose"]
    }
});
