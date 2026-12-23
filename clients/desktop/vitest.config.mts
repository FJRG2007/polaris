import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/** Mirrors the `@/*` and `@tv-compat/*` path aliases from tsconfig. The tests cover the pure modules,
 *  so nothing here needs an Electron runtime. */
export default defineConfig({
    resolve: {
        // The shared session encryption imports these by name; resolve them from this app.
        dedupe: ["@hpke/hybridkem-x-wing", "@noble/curves", "@noble/hashes"],
        alias: {
            "@tv-compat": fileURLToPath(new URL("../../dashboard/packages/core/src/tv-compat", import.meta.url)),
            "@toolchain": fileURLToPath(new URL("../../dashboard/packages/core/src/toolchain", import.meta.url)),
            // Shared modules, and the zod they import resolved from this app as
            // the bundle resolves it (build/node-build.mjs).
            "@polaris/core-rs/native": fileURLToPath(new URL("../../dashboard/packages/core-rs/src/native.ts", import.meta.url)),
            "@polaris/chat-crypto": fileURLToPath(new URL("../../dashboard/packages/chat-crypto/src", import.meta.url)),
            "@polaris/core": fileURLToPath(new URL("../../dashboard/packages/core/src", import.meta.url)),
            zod: fileURLToPath(new URL("./node_modules/zod", import.meta.url)),
            "@": fileURLToPath(new URL("./src", import.meta.url))
        }
    },
    test: {
        include: ["test/**/*.test.ts"]
    }
});
