import { join } from "node:path";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as plugins from "../src/device-plugins.js";

const ROOT = join(import.meta.dirname, "../../../../clients/device-plugins");
const IDS = readdirSync(ROOT, { withFileTypes: true }).filter((item) => item.isDirectory() && existsSync(join(ROOT, item.name, "manifest.json"))).map((item) => item.name);

describe("the repository's plugin manifests", () => {
    it.each(IDS)("%s reads as a manifest, so the app does not refuse the package", (id) => {
        const parsed = plugins.pluginManifestSchema.safeParse(JSON.parse(readFileSync(join(ROOT, id, "manifest.json"), "utf8")));
        expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    });
});
