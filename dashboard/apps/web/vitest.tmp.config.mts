import { defineConfig } from "vitest/config";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const req = createRequire(import.meta.url);
const at = (p: string) => resolve(import.meta.dirname, p);
export default defineConfig({
    oxc: { jsx: { runtime: "automatic" } },
    plugins: [{
        name: "missing-as-empty", enforce: "pre",
        async resolveId(id, from) {
            if (id === "\0empty" ) return id;
            if (/^[./\0@]?\//.test(id) || id.startsWith(".") || id.startsWith("node:") || id.startsWith("@/") || /^[A-Z]:/i.test(id)) return null;
            if (id === "@polaris/auth") return "\0empty";
            const found = await this.resolve(id, from, { skipSelf: true }).catch(() => null);
            if (found) return found;
            try { req.resolve(id); return null; } catch { console.log("stubbed", id); return "\0empty"; }
        },
        load(id) { return id === "\0empty" ? "export default {};" : null; }
    }],
    resolve: { alias: [
        { find: /^@polaris-app\/places\/(.*)$/, replacement: at("../places") + "/$1" },
        { find: /^@polaris\/app-host\/client$/, replacement: at("../../packages/app-host/src/client.ts") },
        { find: /^@polaris\/app-host$/, replacement: at("../../packages/app-host/src/index.ts") },
        { find: /^@polaris\/ui\/image-viewer$/, replacement: at("../../packages/ui/src/image-viewer/image-viewer.tsx") },
        { find: /^@polaris\/ui\/image-viewer\/flight$/, replacement: at("../../packages/ui/src/image-viewer/flight.ts") },
        { find: /^@polaris\/ui\/use-zoom-pan$/, replacement: at("../../packages/ui/src/lib/use-zoom-pan.ts") },
        { find: /^@polaris\/ui\/clipboard$/, replacement: at("../../packages/ui/src/lib/clipboard.ts") },
        { find: /^@polaris\/ui\/i18n$/, replacement: at("../../packages/ui/src/i18n.tsx") },
        { find: /^@polaris\/core\/search-text$/, replacement: at("../../packages/core/src/search-text.ts") },
        { find: /^@polaris\/ui$/, replacement: at("../../packages/ui/src/index.ts") },
        { find: /^zod$/, replacement: "zod/v3" },
        { find: /^@\//, replacement: at("src") + "/" },
        { find: /^@polaris\/core-rs\/(.*)$/, replacement: at("../../packages/core-rs/src") + "/$1.ts" },
        { find: /^@polaris\/core$/, replacement: at("../../packages/core/src/index.ts") }
    ] },
    test: { environment: "node", setupFiles: ["./test/setup/app-host.ts", "./test/setup/layout-box.ts"] }
});
