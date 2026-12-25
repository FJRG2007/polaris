/**
 * What a marketplace row offers: installed, installable, a provider with a
 * key, one without, and nothing - with the reason. Plus the provider chosen
 * online and how an install's progress is read.
 */

import { describe, expect, it } from "vitest";
import { addKeyHref, addKeyOf } from "@/lib/marketplace/add-key-link";
import { chooseOnline, type OnlineRow } from "@/lib/marketplace/online-choice";
import { installStep, rowActions, type RowInput } from "@/lib/marketplace/row-action";

const LOCAL: RowInput = {
    localRepo: "example-org/Model-8B-GGUF",
    kind: "text",
    canDownload: true,
    installed: false,
    installing: null,
    target: { kind: "computer", id: "11111111-1111-4111-8111-111111111111", reason: null },
    pending: false,
    fit: { quant: "Q4_K_M", build: false, verdict: "fits" }
};

const KEYED = {
    use: {
        entryId: "openrouter:example/model-8b",
        provider: "openrouter",
        providerName: "OpenRouter"
    },
    addKey: null
};
const UNKEYED = { use: null, addKey: { provider: "groq", providerName: "Groq" } };

describe("rowActions", () => {
    it("opens an installed model in chat", () => {
        expect(rowActions({ ...LOCAL, installed: true }).local).toEqual({ kind: "installed" });
    });

    it("installs the recommended file on the picked place in one click", () => {
        expect(rowActions(LOCAL)).toEqual({
            local: {
                kind: "install",
                target: { kind: "computer", id: LOCAL.target!.id },
                quant: "Q4_K_M"
            },
            online: null,
            reason: null
        });
    });

    it("shows progress while it installs", () => {
        expect(rowActions({ ...LOCAL, installing: { percent: 40 } }).local).toEqual({
            kind: "installing",
            percent: 40
        });
    });

    it("uses a provider the person holds a key for", () => {
        expect(rowActions({ ...LOCAL, localRepo: null, online: KEYED })).toEqual({
            local: null,
            online: { kind: "use", entryId: KEYED.use.entryId, providerName: "OpenRouter" },
            reason: "not-local"
        });
    });

    it("offers to add a key for the cheapest provider when none is held", () => {
        expect(rowActions({ ...LOCAL, localRepo: null, online: UNKEYED }).online).toEqual({
            kind: "add-key",
            provider: "groq",
            providerName: "Groq"
        });
    });

    it("offers both when the model runs locally and online", () => {
        const both = rowActions({ ...LOCAL, online: KEYED });
        expect(both.local?.kind).toBe("install");
        expect(both.online?.kind).toBe("use");
    });

    it("says why when nothing applies", () => {
        expect(rowActions({ ...LOCAL, localRepo: null }).reason).toBe("no-provider");
        expect(rowActions({ ...LOCAL, canDownload: false }).reason).toBe("no-place");
        expect(
            rowActions({ ...LOCAL, target: { ...LOCAL.target!, reason: "offline" } }).reason
        ).toBe("place-busy");
        expect(rowActions({ ...LOCAL, fit: null, pending: true }).reason).toBe("checking");
        expect(rowActions({ ...LOCAL, fit: null }).reason).toBe("unsized");
        expect(rowActions({ ...LOCAL, fit: { ...LOCAL.fit!, build: true } }).reason).toBe(
            "no-file"
        );
        expect(rowActions({ ...LOCAL, fit: { ...LOCAL.fit!, verdict: "no" } }).reason).toBe(
            "too-big"
        );
        expect(rowActions({ ...LOCAL, kind: "image" }).reason).toBe("no-provider");
    });
});

describe("chooseOnline", () => {
    const row = (
        id: string,
        provider: string | null,
        priceIn: number | null,
        priceOut: number | null
    ): OnlineRow => ({
        id,
        target: provider ? { provider, model: "m" } : null,
        priceIn,
        priceOut
    });
    const rows = [
        row("a", "dear", 5, 15),
        row("b", "free", 0, 0),
        row("c", "unpriced", null, null),
        row("d", null, 0, 0)
    ];

    it("uses the cheapest provider with a key", () => {
        expect(chooseOnline(rows, (slug) => slug === "dear" || slug === "unpriced").use).toEqual({
            entryId: "a",
            provider: "dear",
            providerName: "dear"
        });
    });

    it("without a key, offers the free or cheapest callable provider", () => {
        expect(chooseOnline(rows, () => false)).toEqual({
            use: null,
            addKey: { provider: "free", providerName: "free" }
        });
    });

    it("offers nothing when no provider can be called", () => {
        expect(chooseOnline([row("d", null, 0, 0)], () => true)).toEqual({
            use: null,
            addKey: null
        });
    });
});

describe("installStep", () => {
    const held = {
        phase: "running" as const,
        percent: null,
        chatHref: null,
        target: { kind: "computer" as const, id: "pc" },
        quant: "Q4_K_M",
        startedAt: 0
    };
    const on = (phase: string, receivedBytes = 0) =>
        [
            {
                kind: "computer" as const,
                id: "pc",
                downloads: [
                    {
                        ref: "r",
                        quant: "Q4_K_M",
                        phase,
                        code: null,
                        receivedBytes,
                        sizeBytes: 100,
                        checked: false,
                        chatHref: phase === "done" ? "/polar?new=1" : null
                    }
                ]
            }
        ] as never;

    it("reads progress, completion with its chat link, and failure", () => {
        expect(installStep(held, on("downloading", 40), 1000)).toMatchObject({
            phase: "running",
            percent: 40
        });
        expect(installStep(held, on("done", 100), 1000)).toMatchObject({
            phase: "done",
            chatHref: "/polar?new=1"
        });
        expect(installStep(held, on("failed"), 1000).phase).toBe("failed");
    });

    it("waits for the machine to start, then gives up", () => {
        expect(installStep(held, [], 1000).phase).toBe("running");
        expect(installStep(held, [], 10 * 60_000).phase).toBe("failed");
    });
});

describe("the add-key link", () => {
    it("names one provider and reads back only a valid slug", () => {
        expect(addKeyHref("groq")).toBe("/polar/settings/providers?addKey=groq");
        expect(addKeyOf("?addKey=groq")).toBe("groq");
        expect(addKeyOf("?addKey=%3Cscript%3E")).toBeNull();
        expect(addKeyOf("?addKey=")).toBeNull();
        expect(addKeyOf("")).toBeNull();
    });
});
