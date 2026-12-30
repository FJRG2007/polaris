/**
 * The public page's door, its look's validation, and what other sites embed.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({ statusPage: { findFirst: vi.fn() } }));
const visitor = vi.hoisted(() => ({
    user: null as null | { email: string },
    ip: "203.0.113.7",
    cookies: new Map<string, string>()
}));
vi.mock("@polaris/db", () => ({ prisma }));
vi.mock("next/headers", () => ({
    cookies: async () => ({
        get: (name: string) => {
            const value = visitor.cookies.get(name);
            return value === undefined ? undefined : { value };
        }
    })
}));
vi.mock("@polaris/app-host", () => ({
    host: {
        session: { guardedUser: async () => visitor.user },
        requestContext: { clientIp: async () => visitor.ip }
    }
}));

import {
    door,
    hashPassword,
    passCookie,
    passValid,
    passwordMatches,
    signPass
} from "@polaris-app/status-pages/src/lib/access";
import {
    accessInput,
    brandingInput,
    hslTriplet,
    ipAllowed
} from "@polaris-app/status-pages/src/model/access";
import { badgeSvg, widgetScript } from "@polaris-app/status-pages/src/model/embed";

const PAGE = "01900000-0000-7000-8000-000000000001";

function page(access: string, allowList: string[] = []) {
    prisma.statusPage.findFirst.mockResolvedValue({
        id: PAGE,
        title: "Acme",
        access,
        accessSecret: "secret",
        allowList
    });
}

describe("passes and passwords", () => {
    it("holds only for its page, its secret and its time", () => {
        const pass = signPass("secret", PAGE, 2_000);
        expect(passValid(pass, "secret", PAGE, 1_000)).toBe(true);
        expect(passValid(pass, "secret", PAGE, 3_000)).toBe(false);
        expect(passValid(pass, "rotated", PAGE, 1_000)).toBe(false);
        expect(passValid(pass, "secret", "other", 1_000)).toBe(false);
        expect(passValid("2000.forged", "secret", PAGE, 1_000)).toBe(false);
    });

    it("matches a password against its salted hash", () => {
        const stored = hashPassword("correct horse");
        expect(passwordMatches("correct horse", stored)).toBe(true);
        expect(passwordMatches("wrong horse", stored)).toBe(false);
        expect(passwordMatches("anything", "")).toBe(false);
    });
});

describe("the door", () => {
    beforeEach(() => {
        visitor.user = null;
        visitor.cookies.clear();
    });

    it("keeps a private page shut until the visitor has a pass or an account", async () => {
        page("password");
        expect((await door("acme"))?.open).toBe(false);
        visitor.cookies.set(passCookie(PAGE), signPass("secret", PAGE, Date.now() + 60_000));
        expect((await door("acme"))?.open).toBe(true);
        visitor.cookies.clear();
        page("signin");
        expect((await door("acme"))?.open).toBe(false);
        visitor.user = { email: "a@example.com" };
        expect((await door("acme"))?.open).toBe(true);
    });

    it("lets in a listed account or address range", async () => {
        page("allowlist", ["@example.com"]);
        expect((await door("acme"))?.open).toBe(false);
        visitor.user = { email: "a@example.com" };
        expect((await door("acme"))?.open).toBe(true);
        visitor.user = null;
        page("allowlist", ["203.0.113.0/24"]);
        expect((await door("acme"))?.open).toBe(true);
        expect(ipAllowed(["203.0.113.0/24"], "198.51.100.1")).toBe(false);
    });
});

describe("settings", () => {
    it("refuses a short password, an empty list and CSS that could leave its element", () => {
        const base = { id: PAGE };
        expect(accessInput.safeParse({ ...base, access: "password", password: "short" }).success)
            .toBe(false);
        expect(accessInput.safeParse({ ...base, access: "allowlist" }).success).toBe(false);
        expect(brandingInput.safeParse({ ...base, customCss: "</style><script>" }).success).toBe(
            false
        );
        expect(brandingInput.safeParse({ ...base, logo: "https://example.com/a.png" }).success)
            .toBe(false);
        expect(brandingInput.safeParse({ ...base, timezone: "Nowhere/City" }).success).toBe(false);
        expect(hslTriplet("#ff0000")).toBe("0 100% 50%");
    });
});

describe("embeds", () => {
    it("escapes what goes into the badge and the script", () => {
        expect(badgeSvg("<a>", "Up", "#000")).not.toContain("<a>");
        const script = widgetScript({ url: "https://x.test", text: "</script>", color: "#000" });
        expect(script).not.toContain("</script>");
    });
});
