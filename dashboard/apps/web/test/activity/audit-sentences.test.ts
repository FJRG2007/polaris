/**
 * Every action the source writes to the audit trail reads as a sentence, in
 * every locale, and nothing a reader is shown is the raw document behind it.
 *
 * The first test is the one that fails when somebody adds a `recordAudit` with a
 * new action and no sentence: it reads every write off the syntax tree (see
 * support/audit-actions-in-source) and asks the catalog for each key.
 */

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import enUS from "../../messages/en-US/auditActions.json";
import esES from "../../messages/es-ES/auditActions.json";
import { auditSentenceKey, describeAudit } from "@/lib/audit-describe";
import { auditActionsIn, auditActionsInSource } from "./support/audit-actions-in-source";

const DASHBOARD = fileURLToPath(new URL("../../../../", import.meta.url));

describe("the audit sentence catalog", () => {
    const written = auditActionsInSource(DASHBOARD);

    it("finds the writes it is meant to cover", () => {
        // A floor, so an extractor that silently stopped finding anything fails
        // here rather than passing every key it no longer sees.
        expect(written.length).toBeGreaterThan(900);
        const keys = written.map((found) => found.key);
        expect(keys).toContain("account.session.device-bound");
        expect(keys).toContain("drive.view");
        expect(keys).toContain("docker.container.*");
    });

    it("has a sentence for every action the source writes", () => {
        const missing = written
            .filter((found) => !Object.hasOwn(enUS, found.key))
            .map((found) => `${found.key} (${found.file})`);
        expect(missing, "add these to messages/*/auditActions.json").toEqual([]);
    });

    it("carries the same actions in every locale", () => {
        expect(Object.keys(esES).sort()).toEqual(Object.keys(enUS).sort());
    });

    it("words every sentence without a hole a reader would see", () => {
        for (const key of Object.keys(enUS)) {
            const action = key.replaceAll("*", "sample");
            for (const locale of ["en-US", "es-ES"] as const) {
                const sentence = describeAudit(locale, action, "");
                expect(sentence, `${locale} ${key}`).not.toMatch(/[{}]/);
                expect(sentence.trim(), `${locale} ${key}`).not.toBe("");
            }
        }
    });
});

describe("one entry as a sentence", () => {
    it("reads a browser binding as the sentence it is, not its document", () => {
        const metadata = JSON.stringify({ via: "dbsc", alg: "ES256" });
        expect(describeAudit("en-US", "account.session.device-bound", metadata)).toBe(
            "Bound to the browser's key (DBSC, ES256)"
        );
        expect(describeAudit("es-ES", "account.session.device-bound", metadata)).toBe(
            "Vinculada a la clave del navegador (DBSC, ES256)"
        );
    });

    it("drops the parenthesis an older entry has nothing to fill", () => {
        expect(describeAudit("en-US", "account.session.device-bound", "")).toBe(
            "Bound to the browser's key"
        );
    });

    it("names what a runtime-built action did", () => {
        expect(describeAudit("en-US", "docker.container.restart", "")).toBe(
            "Container action: restart"
        );
        expect(describeAudit("en-US", "account.ai-key.added", "")).toBe("Added an AI provider key");
        expect(auditSentenceKey("admin.instance.ai-key.deleted")?.key).toBe("*.ai-key.deleted");
    });

    it("prefers the action's own sentence over a pattern that also matches it", () => {
        expect(auditSentenceKey("account.api-key.enabled")?.key).toBe("account.api-key.enabled");
        expect(auditSentenceKey("account.api-key.paused")?.key).toBe("account.api-key.*");
    });

    it("reads an action nobody wrote a sentence for as the area it happened in", () => {
        const sentence = describeAudit(
            "en-US",
            "someday.thing.happened",
            JSON.stringify({ token: "abc" })
        );
        expect(sentence).toBe("Activity in someday");
        expect(describeAudit("es-ES", "someday.thing.happened", "")).toBe("Actividad en someday");
    });

    it("never offers a secret to a sentence", () => {
        const sentence = describeAudit(
            "en-US",
            "account.session.device-bound",
            JSON.stringify({
                via: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
                alg: "ES256"
            })
        );
        expect(sentence).not.toContain("EYJ");
        expect(sentence).toContain("ES256");
    });
});

describe("the extractor", () => {
    it("reads literals, templates, conditionals, constants and what a helper returns", () => {
        const found = auditActionsIn(
            "sample.ts",
            `
            const DONE = "sample.done";
            function verb(inline: boolean) { return inline ? "sample.view" : "sample.download"; }
            await recordAudit({ actorId, action: "sample.created" });
            await recordAudit({ actorId, action: ok ? "sample.ok" : "sample.failed" });
            await recordAudit({ actorId, action: \`sample.thing.\${what}\` });
            await recordAudit({ actorId, action: DONE });
            await recordAudit({ actorId, action: verb(true) });
            await prisma.auditLog.create({ data: { action: "sample.direct" } });
            await audit(actorId, "sample.helper", {});
            const notAudit = { action: "sample.ignored" };
            `
        );
        expect(found.sort()).toEqual(
            [
                "sample.created",
                "sample.direct",
                "sample.done",
                "sample.download",
                "sample.failed",
                "sample.helper",
                "sample.ok",
                "sample.thing.*",
                "sample.view"
            ].sort()
        );
    });
});
