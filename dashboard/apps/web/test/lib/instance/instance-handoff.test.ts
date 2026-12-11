import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
    HANDOFF_TTL_MS,
    handoffKey,
    handoffTargets,
    landingPath,
    mintTicket,
    readTicket,
    sameBrowser
} from "@/lib/instance-handoff";

const key = handoffKey(generateKeyPairSync("ed25519").privateKey);
const other = handoffKey(generateKeyPairSync("ed25519").privateKey);
const lan = "https://lan-192-168-1-2.example.com";
const grant = { userId: "user-1", sessionId: "session-1", origin: lan };

describe("session handoff tickets", () => {
    it("reads back what was minted, on the origin it names", () => {
        const { ticket, expiresAt } = mintTicket(key, grant, 1_000);
        expect(expiresAt).toBe(1_000 + HANDOFF_TTL_MS);
        expect(readTicket(key, ticket, lan, 2_000)).toMatchObject({ ...grant, expiresAt });
    });

    it("refuses it on any other origin", () => {
        const { ticket } = mintTicket(key, grant);
        expect(readTicket(key, ticket, "https://polaris.local")).toBeNull();
        expect(readTicket(key, ticket, "https://polaris.example.com")).toBeNull();
    });

    it("refuses one minted by another instance", () => {
        const { ticket } = mintTicket(other, grant);
        expect(readTicket(key, ticket, lan)).toBeNull();
    });

    it("refuses it once out of date", () => {
        const { ticket } = mintTicket(key, grant, 0);
        expect(readTicket(key, ticket, lan, HANDOFF_TTL_MS)).toBeNull();
    });

    it("refuses a payload changed after minting, even with a valid shape", () => {
        const { ticket } = mintTicket(key, grant);
        const [payload, tag] = ticket.split(".");
        const changed = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8"));
        changed.u = "user-2";
        const forged = `${Buffer.from(JSON.stringify(changed)).toString("base64url")}.${tag}`;
        expect(readTicket(key, forged, lan)).toBeNull();
    });

    it("refuses junk without throwing", () => {
        for (const junk of [undefined, 7, "", ".", "a.b", "a.b.c", "x".repeat(5_000)]) {
            expect(readTicket(key, junk, lan)).toBeNull();
        }
    });

    it("gives every ticket its own nonce", () => {
        const one = readTicket(key, mintTicket(key, grant).ticket, lan);
        const two = readTicket(key, mintTicket(key, grant).ticket, lan);
        expect(one?.nonce).not.toBe(two?.nonce);
    });
});

describe("a ticket presented by a browser", () => {
    const brave = {
        userAgent:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
        userAgentBrands: '"Chromium";v="142", "Brave";v="142", "Not_A Brand";v="99"',
        userAgentPlatform: '"Windows"'
    };

    it("is the asking session's when it is the same browser on the same system", () => {
        expect(sameBrowser(brave, brave)).toBe(true);
    });

    it("still is after the browser updated itself in between", () => {
        const updated = {
            userAgent: brave.userAgent.replace("142.0.0.0", "143.0.0.0"),
            userAgentBrands: brave.userAgentBrands.replace(/142/g, "143"),
            userAgentPlatform: brave.userAgentPlatform
        };
        expect(sameBrowser(brave, updated)).toBe(true);
    });

    it("is not when another browser presents it", () => {
        const firefox = {
            userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
            userAgentBrands: null,
            userAgentPlatform: null
        };
        expect(sameBrowser(brave, firefox)).toBe(false);
    });

    it("is not when another system presents it", () => {
        const phone = {
            userAgent:
                "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
            userAgentBrands: brave.userAgentBrands,
            userAgentPlatform: '"Android"'
        };
        expect(sameBrowser(brave, phone)).toBe(false);
    });

    it("is not refused when the asking session never recorded its browser", () => {
        expect(sameBrowser(null, brave)).toBe(true);
        expect(sameBrowser({ userAgent: null, userAgentBrands: null, userAgentPlatform: null }, brave)).toBe(true);
    });
});

describe("where a handoff lands", () => {
    it("keeps a path on the same origin", () => {
        expect(landingPath("/chat/abc?x=1")).toBe("/chat/abc?x=1");
    });

    it("never leaves the origin", () => {
        for (const away of ["https://evil.example", "//evil.example", "/\\evil.example", "evil", "/a\nb", null]) {
            expect(landingPath(away)).toBe("/");
        }
    });
});

describe("which addresses get a ticket", () => {
    it("every https alternate but the one asking", () => {
        const here = "https://polaris.example.com";
        expect(handoffTargets([here, lan, "https://192.168.1.2", "http://polaris.local"], here)).toEqual([
            lan,
            "https://192.168.1.2"
        ]);
    });
});
