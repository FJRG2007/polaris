import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Deploy against two real servers, on its own: none of the unit suite's setup files, and
 * the scenarios in the order written, each going on from the one before. Needs a migrated
 * PostgreSQL and what servers.sh made (E2E_SERVERS_DIR); see
 * .github/workflows/deploy-servers-e2e.yml.
 */
export default defineConfig({
    resolve: {
        alias: { "@": fileURLToPath(new URL("../../../src", import.meta.url)) }
    },
    test: {
        root: import.meta.dirname,
        include: ["*.e2e.ts"],
        fileParallelism: false,
        sequence: { concurrent: false },
        bail: 0,
        testTimeout: 900_000,
        hookTimeout: 900_000,
        reporters: ["default"]
    }
});
