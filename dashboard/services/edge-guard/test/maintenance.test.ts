/**
 * A service off the air on purpose, asked for the way Traefik asks: what its visitors
 * get, who still gets through, and the words a service that fell over is given.
 */

import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { encodeGuardRule } from "@polaris/core/waf";
import { createGuardServer } from "../src/server.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { downPagePath, VACANT_PATH, type GuardMaintenance } from "@polaris/core";

const NOW = 1_800_000_000;
let guard: Server;
let guardUrl = "";

beforeAll(async () => {
    guard = createGuardServer(() => ({
        secret: "test-secret-at-least-16-chars",
        authorizeUrl: "https://polaris",
        cookieName: "polaris.edge",
        now: NOW
    }));
    await new Promise<void>((done) => guard.listen(0, "127.0.0.1", done));
    guardUrl = `http://127.0.0.1:${(guard.address() as AddressInfo).port}`;
});

afterAll(async () => {
    await new Promise<void>((done) => guard.close(() => done()));
});

const ask = (
    maintenance: GuardMaintenance,
    headers: Record<string, string> = {},
    requireLogin = false
) =>
    fetch(`${guardUrl}/authz`, {
        headers: {
            "x-polaris-waf": encodeGuardRule({
                deny: ["192.0.2.1"],
                requireLogin,
                rules: [],
                maintenance
            }),
            "x-forwarded-for": "198.51.100.4",
            "x-forwarded-host": "shop.example.com",
            "x-forwarded-proto": "https",
            "x-forwarded-uri": "/",
            accept: "text/html",
            ...headers
        },
        redirect: "manual"
    });

describe("a service in maintenance", () => {
    const page: GuardMaintenance = { title: "Moving house", message: "", allow: ["203.0.113.7"] };

    it("answers 503 with the owner's page, ahead of the login", async () => {
        const response = await ask(page, {}, true);
        expect(response.status).toBe(503);
        expect(response.headers.get("x-polaris-guard-answer")).toBe("maintenance");
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
        expect(await response.text()).toContain("Moving house");
    });

    it("gives a program one line, not a page", async () => {
        const body = await (await ask(page, { accept: "application/json" })).text();
        expect(body).toBe("This service is down for maintenance.\n");
    });

    it("lets a named address through, and everybody once it has ended", async () => {
        expect((await ask(page, { "x-forwarded-for": "203.0.113.7" })).status).toBe(200);
        expect((await ask({ ...page, until: NOW - 1 })).status).toBe(200);
        expect((await ask({ ...page, until: NOW + 60 })).status).toBe(503);
    });

    it("still refuses a blocked address, and still asks a named one to sign in", async () => {
        expect((await ask(page, { "x-forwarded-for": "192.0.2.1" })).status).toBe(403);
        expect((await ask(page, { "x-forwarded-for": "203.0.113.7" }, true)).status).toBe(302);
    });
});

describe("a service that is down", () => {
    const shown = (path: string) =>
        fetch(`${guardUrl}${path}`, { headers: { accept: "text/html" } });

    it("shows the owner's words, and Polaris's own without any", async () => {
        const own = await shown(downPagePath({ title: "Back soon", message: "Call <us>" }));
        expect(own.status).toBe(502);
        const body = await own.text();
        expect(body).toContain("Back soon");
        expect(body).toContain("Call &lt;us&gt;");
        expect(await (await shown(`${VACANT_PATH}/down`)).text()).toContain(
            "This app is not running"
        );
    });
});
