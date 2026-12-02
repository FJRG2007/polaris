/** Every word the session lifecycle shows is in both locales, the same keys. */

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { flattenCatalog, type Catalog } from "@polaris/core";

const MESSAGES = join(__dirname, "../../../messages");
const SRC = join(__dirname, "../../../src");

function block(locale: string): Map<string, string> {
    const polar = JSON.parse(readFileSync(join(MESSAGES, locale, "polar.json"), "utf8")) as Record<string, Catalog>;
    return flattenCatalog({ sessionLifecycle: polar.sessionLifecycle! } as Catalog);
}

function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
    });
}

describe("the sessionLifecycle catalog", () => {
    const en = block("en-US");
    const es = block("es-ES");

    it("has the same keys in English and Spanish, none empty", () => {
        expect([...es.keys()].sort()).toEqual([...en.keys()].sort());
        for (const [key, text] of [...en, ...es]) expect(text.trim(), key).not.toBe("");
    });

    it("holds every key the code names", () => {
        const missing: string[] = [];
        for (const file of files(SRC)) {
            const source = readFileSync(file, "utf8");
            for (const match of source.matchAll(/"(sessionLifecycle\.[A-Za-z0-9_.]+)"/g)) {
                if (!en.has(match[1]!)) missing.push(`${file}: ${match[1]}`);
            }
            // A key built from a value: every value it can take is there.
            for (const match of source.matchAll(/`(sessionLifecycle\.[A-Za-z0-9_.]+)\.\$\{/g)) {
                if (![...en.keys()].some((key) => key.startsWith(`${match[1]}.`))) missing.push(`${file}: ${match[1]}.*`);
            }
        }
        expect(missing).toEqual([]);
    });

    it("words every refusal the libraries can give", () => {
        for (const refusal of ["notFound", "notLive", "notFinished", "failed"]) expect(en.has(`sessionLifecycle.errors.child.${refusal}`)).toBe(true);
        for (const refusal of ["notFound", "self", "gone", "kept", "queueFull", "failed"])
            expect(en.has(`sessionLifecycle.errors.send.${refusal}`)).toBe(true);
        for (const refusal of ["notFound", "tooMany", "past", "repo", "session", "invalid", "busy"])
            expect(en.has(`sessionLifecycle.errors.schedule.${refusal}`)).toBe(true);
        for (const status of ["started", "queued", "delivered", "skipped", "failed"]) {
            expect(en.has(`sessionLifecycle.scheduled.status.${status}`)).toBe(true);
            expect(en.has(`sessionLifecycle.scheduled.ran.${status}`)).toBe(true);
        }
        for (const status of ["all", "live", "needs_you", "working", "failed", "done"]) expect(en.has(`sessionLifecycle.status.${status}`)).toBe(true);
    });

    it("names the scheduled-task notice in the notification settings, in both locales", () => {
        for (const locale of ["en-US", "es-ES"]) {
            const catalog = JSON.parse(readFileSync(join(MESSAGES, locale, "accountNotifications.json"), "utf8")) as {
                events: Record<string, { label: string }>;
            };
            expect(catalog.events.agentSchedule?.label, locale).toBeTruthy();
        }
    });
});
