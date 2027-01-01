/** Firewall is an app of its own at /firewall, and every address it had under Apps still lands. */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import config from "../../next.config.mjs";
import { APP_SECTIONS, POLARIS_APPS } from "@/lib/apps";
import { screenFor } from "@/lib/polar/screen";

const ROUTES = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "app", "(app)");

interface Rule {
    source: string;
    destination: string;
    permanent: boolean;
}

const SECTIONS = ["", "/protections", "/lists", "/sites", "/traffic", "/trusted", "/bans", "/jails"] as const;

describe("firewall redirects", () => {
    it("forward the old root and every sub-path, keeping the rest of the address", async () => {
        const rules = (await config.redirects()) as Rule[];
        const root = rules.find(({ source }) => source === "/apps/firewall");
        const rest = rules.find(({ source }) => source === "/apps/firewall/:path*");
        expect(root?.destination).toBe("/firewall");
        expect(rest?.destination).toBe("/firewall/:path*");
        // Temporary on purpose: a permanent redirect is cached by the browser for good.
        expect([root?.permanent, rest?.permanent]).toEqual([false, false]);
    });

    it("send a project's firewall straight to the scoped screen", async () => {
        const rules = (await config.redirects()) as Rule[];
        const rule = rules.find(({ source }) => source === "/apps/deploy/:projectId/firewall");
        expect(rule?.destination).toBe("/firewall?scope=project&id=:projectId");
    });

    it.each(SECTIONS)("land on a page that exists: /firewall%s", (section) => {
        expect(existsSync(join(ROUTES, "firewall", ...section.split("/").filter(Boolean), "page.tsx"))).toBe(true);
    });

    it("leave nothing at the old location", () => {
        expect(existsSync(join(ROUTES, "apps", "firewall"))).toBe(false);
    });
});

describe("firewall navigation", () => {
    const app = POLARIS_APPS.find(({ id }) => id === "firewall");

    it("is a top-level app gated by the permission the old screen needed", () => {
        expect(app?.href).toBe("/firewall");
        expect(app?.permission).toBe("deploy.manage");
    });

    it("is no longer a section of the Apps rail", () => {
        expect((APP_SECTIONS.apps ?? []).filter(({ href }) => href.includes("firewall"))).toEqual([]);
    });

    it("has a rail page for every section, the instance-wide ones for operators only (sites are the caller's own)", () => {
        const rail = APP_SECTIONS.firewall ?? [];
        expect(rail.map(({ href }) => href)).toEqual(SECTIONS.map((section) => `/firewall${section}`));
        expect(rail.map(({ needs }) => needs)).toEqual([
            undefined,
            undefined,
            undefined,
            undefined,
            "system.manage",
            "system.manage",
            "system.manage",
            "system.manage"
        ]);
    });

    it("is what a screen's address resolves to", () => {
        expect(screenFor("/firewall/bans")).toEqual({ app: "firewall", section: "Blocked" });
        expect(screenFor("/firewall")).toEqual({ app: "firewall", section: "Rules" });
    });
});
