/**
 * The local models catalog and model server live in Polar, not on a server's
 * page: the page only links there.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import servers from "../../../messages/en-US/servers.json";

const root = join(__dirname, "../../../src/app/(app)");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("local models placement", () => {
    it("the server page does not render the catalog and links to Polar", () => {
        const page = read("apps/servers/[serverId]/server-detail.tsx");
        expect(page).not.toContain("ServerModels");
        expect(page).not.toContain("server-models");
        expect(page).toContain("/polar/settings/local-models");
        expect(servers).not.toHaveProperty("models");
    });

    it("Polar renders the catalog", () => {
        const studio = read("polar/settings/local-models/polar-local-models.tsx");
        expect(studio).toContain("<ServerModels serverId={screen.serverId} />");
    });
});
