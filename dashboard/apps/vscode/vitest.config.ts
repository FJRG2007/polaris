import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
    resolve: {
        // The editor's API exists only inside the editor, and the SDK's source
        // is read directly so a test needs no build of it first.
        alias: { vscode: here("./test/support/vscode.ts"), "@polaris/sdk": here("../../packages/sdk/src/index.ts") }
    },
    test: {
        include: ["test/**/*.test.ts"],
        environment: "node"
    }
});
