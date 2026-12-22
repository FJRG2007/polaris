/**
 * Producers that used to point their notice at a list now point at the record.
 *
 * An alarm's notice opened the Watch overview, a lapsed sign-in opened every
 * connection, a failed backup opened every protected thing, a switched-off
 * webhook opened every webhook, and a run paused for credit opened every run.
 * Each now names the one thing it is about, in a form the destination reads to
 * open or mark it.
 */

import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));

describe("deep links from producers", () => {
    it("an alarm opens the thing it watches, on that alarm", async () => {
        const { alarmHref } = await import("@/lib/watch/alarm-evaluator");
        expect(alarmHref({ id: "alarm-1", targetType: "host", targetId: "host-1" })).toBe(
            "/watch/server/host-1?alarm=alarm-1"
        );
        expect(alarmHref({ id: "alarm-2", targetType: "application", targetId: "app-1" })).toBe(
            "/watch/service/app-1?alarm=alarm-2"
        );
        expect(alarmHref({ id: "alarm-3", targetType: "domain", targetId: "example.test" })).toBe(
            "/watch/alarms?alarm=alarm-3"
        );
        const evaluator = await readFile(`${SRC}lib/watch/alarm-evaluator.ts`, "utf8");
        expect(evaluator).toContain("href: alarmHref(alarm)");
        expect(evaluator).not.toContain('href: "/watch",');
    });

    it("the alarm pages mark the linked alarm and keep it through their redirects", async () => {
        const page = await readFile(`${SRC}app/(app)/watch/[kind]/[id]/page.tsx`, "utf8");
        expect(page.match(/\$\{keep\}/g)?.length).toBe(2);
        for (const view of ["watch-subject-detail.tsx", "watch-view.tsx"]) {
            const source = await readFile(`${SRC}app/(app)/watch/${view}`, "utf8");
            expect(source).toContain('useLinkedRecord(\n        "alarm"');
            expect(source).toContain("id={`alarm-${alarm.id}`}");
        }
    });

    it("a linked service's notice opens that service's card", async () => {
        const { connectionCardHref } = await import("@/lib/connections/health");
        expect(connectionCardHref("github")).toBe("/account/connections?provider=github");
        expect(connectionCardHref(null)).toBe("/account/connections");
        const health = await readFile(`${SRC}lib/connections/health.ts`, "utf8");
        const suggest = await readFile(`${SRC}lib/connections/suggest-link.ts`, "utf8");
        expect(health).not.toContain('href: "/account/connections"');
        expect(suggest).toContain("href: connectionCardHref(slug)");
    });

    it("a failed backup opens the resource it was protecting", async () => {
        const { backupFailureHref } = await import("@/lib/backups/service");
        expect(backupFailureHref("res-1")).toBe("/apps/backups/res-1");
        const service = await readFile(`${SRC}lib/backups/service.ts`, "utf8");
        expect(service).not.toContain('href: "/apps/backups",');
    });

    it("a switched-off webhook opens the list with that hook marked", async () => {
        const { disabledWebhookHref } = await import("@/lib/notifications/outbound-hooks");
        expect(disabledWebhookHref("hook-1")).toBe("/automations/webhooks?webhook=hook-1");
        const view = await readFile(
            `${SRC}app/(app)/automations/webhooks/webhooks-view.tsx`,
            "utf8"
        );
        expect(view).toContain("id={`webhook-${hook.id}`}");
    });

    it("a run paused for credit opens that run", async () => {
        const notices = await readFile(`${SRC}lib/agents/agent-notices.ts`, "utf8");
        expect(notices).toContain("href: runHref(runId)");
        expect(notices).not.toContain('href: "/polar/settings/code-review/runs",');
    });

    it("a device account's alert opens that account's devices", async () => {
        const { connectionAlertHref } = await import("@polaris-app/places/src/lib/account-alerts");
        expect(connectionAlertHref("acct-1")).toBe("/places/devices?account=acct-1");
    });
});
