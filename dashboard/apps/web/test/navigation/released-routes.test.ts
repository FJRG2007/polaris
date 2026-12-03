/**
 * What already-released clients ask for keeps answering after
 * Apps was reorganized.
 *
 * Moving Servers, Network, Code, Databases and Backups out of Apps moved pages
 * only. The API those screens call - and that desktop, extension, mobile and CLI
 * builds of every published version call - stayed where it was.
 */

import { join } from "node:path";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";

const APP_DIR = join(process.cwd(), "src/app");

/** The API routes behind the moved screens, at the addresses clients call. */
const API_ROUTES = [
    "api/servers/edge",
    "api/servers/enrollment-status",
    "api/servers/follow-state",
    "api/servers/github-keys",
    "api/servers/groups",
    "api/servers/removal-plan",
    "api/servers/shared-host",
    "api/tunnels/statuses",
    "api/firewall/rule",
    "api/firewall/address-activity",
    "api/code/work",
    "api/runners/probe",
    "api/runners/principals",
    "api/runners/scope-preview",
    "api/databases/engines",
    "api/databases/managed",
    "api/databases/tunnel-servers",
    "api/backups/keys"
];

describe("routes released clients use", () => {
    it.each(API_ROUTES)("/%s still answers", (route) => {
        expect(existsSync(join(APP_DIR, route, "route.ts"))).toBe(true);
    });
});
