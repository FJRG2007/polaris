import { describe, expect, it } from "vitest";
import { renderAtom, renderRss } from "../../../../status-pages/src/model/feed";
import {
    normalizeDestination,
    subscribeInput,
    wants,
    webhookPayload
} from "../../../../status-pages/src/model/subscriptions";

describe("status page destinations", () => {
    it("stores one form of an address and refuses what a channel cannot take", () => {
        expect(normalizeDestination("email", "  Someone@Example.COM ")).toBe("someone@example.com");
        expect(normalizeDestination("email", "not-an-address")).toBeNull();
        expect(normalizeDestination("webhook", "http://example.com/hook")).toBeNull();
        expect(normalizeDestination("webhook", "https://example.com/hook#x")).toBe(
            "https://example.com/hook"
        );
        expect(normalizeDestination("slack", "https://example.com/services/x")).toBeNull();
        expect(normalizeDestination("discord", "https://discord.com/api/webhooks/1/abc")).toBe(
            "https://discord.com/api/webhooks/1/abc"
        );
    });

    it("validates and normalizes in one schema", () => {
        const parsed = subscribeInput.safeParse({
            slug: "acme",
            channel: "email",
            destination: " A@Example.com "
        });
        expect(parsed.success && parsed.data.destination).toBe("a@example.com");
        expect(
            subscribeInput.safeParse({ slug: "acme", channel: "user", destination: "x" }).success
        ).toBe(false);
    });
});

describe("who hears a notice", () => {
    it("matches by component, and a page-wide notice reaches everybody", () => {
        expect(wants([], ["a"])).toBe(true);
        expect(wants(["a"], [])).toBe(true);
        expect(wants(["a"], ["a", "b"])).toBe(true);
        expect(wants(["c"], ["a"])).toBe(false);
    });

    it("cannot ping a Discord server or inject Slack markup", () => {
        expect(webhookPayload("discord", "@everyone down", {})).toEqual({
            content: "@everyone down",
            allowed_mentions: { parse: [] }
        });
        expect(webhookPayload("slack", "<!channel>", {})).toEqual({ text: "&lt;!channel&gt;" });
    });
});

describe("feeds", () => {
    const feed = {
        title: "Acme <status>",
        url: "https://status.example.com/status/acme",
        updated: "2027-01-02T03:04:05.000Z",
        entries: [{ id: "1", title: "API & web", body: "</item>\u0001", at: "2027-01-02T03:04:05.000Z" }]
    };

    it("escapes what people typed in RSS and Atom", () => {
        for (const xml of [renderRss(feed), renderAtom(feed)]) {
            expect(xml).toContain("Acme &lt;status&gt;");
            expect(xml).toContain("API &amp; web");
            expect(xml).toContain("&lt;/item&gt;");
            expect(xml).not.toContain("\u0001");
        }
    });
});
