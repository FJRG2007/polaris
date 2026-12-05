/**
 * What each encrypted-chat device is called on /account/sessions: named by the
 * live session it is bound to, else by the one live session whose client it
 * matches when it is bound to none, else by what it recorded at registration,
 * else not at all - and the label that reading becomes, in both languages.
 */

import { describe, expect, it } from "vitest";
import { translatorFor } from "@/lib/i18n/translate";
import {
    identifySealedDevice,
    identifySealedDevices,
    sealedDeviceLabel,
    sealedDeviceWhere,
    type SealedDeviceIdentity,
    type SealedDeviceSource,
    type SessionIdentitySource
} from "@/lib/chat/e2ee/sealed-device-names";

const BRAVE_UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BRAVE_BRANDS = '"Brave";v="131", "Chromium";v="131", "Not_A Brand";v="24"';
const ANDROID_APP_UA =
    "Mozilla/5.0 (Linux; Android 14; Pixel 9 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 PolarisMobile/1.2.0";

const session = (over: Partial<SessionIdentitySource> & { id: string }): SessionIdentitySource => ({
    name: "Pegasus",
    browser: "Brave",
    os: "Windows",
    country: "ES",
    deviceName: null,
    approval: "none",
    ...over
});

const device = (over: Partial<SealedDeviceSource> = {}): SealedDeviceSource => ({
    device: "69711049aaaa",
    sessionId: null,
    userAgent: null,
    userAgentBrands: null,
    userAgentPlatform: null,
    ...over
});

describe("matching an encrypted-chat device to what it is", () => {
    it("takes the live session the device is bound to, with its name, country and computer name", () => {
        const identity = identifySealedDevice(device({ sessionId: "s-1" }), [
            session({ id: "s-0", name: "Orion", browser: "Chrome" }),
            session({ id: "s-1", browser: "Polaris Desktop", deviceName: " DESKTOP-1 " })
        ]);
        expect(identity).toEqual({
            kind: "desktop",
            browser: "Polaris Desktop",
            os: "Windows",
            machine: "DESKTOP-1",
            session: { name: "Pegasus", country: "ES" },
            sessionEnded: false
        });
    });

    it("prefers the bound session over the recorded client, which may be older", () => {
        const identity = identifySealedDevice(
            device({ sessionId: "s-1", userAgent: ANDROID_APP_UA, userAgentPlatform: "Android" }),
            [session({ id: "s-1" })]
        );
        expect(identity?.browser).toBe("Brave");
        expect(identity?.session?.name).toBe("Pegasus");
    });

    it("falls back to what the device recorded once its session has ended, and says it ended", () => {
        const identity = identifySealedDevice(
            device({ sessionId: "gone", userAgent: BRAVE_UA, userAgentBrands: BRAVE_BRANDS, userAgentPlatform: "Windows" }),
            [session({ id: "s-1" })]
        );
        // Not matched to the live Brave session: the session it was bound to is the one that ended.
        expect(identity).toEqual({ kind: "browser", browser: "Brave", os: "Windows", machine: null, session: null, sessionEnded: true });
    });

    it("reads the phone app from its recorded user-agent", () => {
        const identity = identifySealedDevice(device({ sessionId: "gone", userAgent: ANDROID_APP_UA }), []);
        expect(identity?.kind).toBe("mobile");
        expect(identity?.os).toBe("Android");
    });

    it("matches a device bound to no session by its client, only when exactly one live session fits", () => {
        const unbound = device({ userAgent: BRAVE_UA, userAgentBrands: BRAVE_BRANDS, userAgentPlatform: "Windows" });
        expect(identifySealedDevice(unbound, [session({ id: "s-1" }), session({ id: "s-2", browser: "Firefox" })])?.session).toEqual({
            name: "Pegasus",
            country: "ES"
        });
        // Two candidates: neither is named, the recorded reading stands.
        const twice = identifySealedDevice(unbound, [session({ id: "s-1" }), session({ id: "s-2", name: "Lyra" })]);
        expect(twice?.session).toBeNull();
        expect(twice?.sessionEnded).toBe(false);
        expect(twice?.browser).toBe("Brave");
    });

    it("never names a device after a sign-in still waiting for approval", () => {
        const identity = identifySealedDevice(device({ sessionId: "s-1" }), [session({ id: "s-1", approval: "pending" })]);
        expect(identity).toBeNull();
    });

    it("leaves an older device with neither a live session nor a recorded client unnamed", () => {
        expect(identifySealedDevice(device(), [session({ id: "s-1" })])).toBeNull();
        expect(identifySealedDevice(device({ sessionId: "gone" }), [session({ id: "s-1" })])).toBeNull();
        expect(identifySealedDevice(device({ sessionId: "gone", userAgent: "curl/8.0" }), [])).toBeNull();
    });

    it("maps every device it can name, by id, and leaves the rest out", () => {
        const named = identifySealedDevices(
            [device({ device: "a", sessionId: "s-1" }), device({ device: "b" })],
            [session({ id: "s-1" })]
        );
        expect([...named.keys()]).toEqual(["a"]);
    });
});

describe("the label a device row shows", () => {
    const en = translatorFor("en-US", "accountSecurity");
    const es = translatorFor("es-ES", "accountSecurity");
    const base: SealedDeviceIdentity = { kind: "browser", browser: "Brave", os: "Windows", machine: null, session: null, sessionEnded: false };

    it("says what kind of device it is, on which system, and the computer's name where known", () => {
        expect(sealedDeviceLabel(en, base)).toBe("Brave on Windows");
        expect(sealedDeviceLabel(en, { ...base, kind: "mobile", browser: "Polaris Mobile", os: "Android" })).toBe("Polaris for Android");
        expect(sealedDeviceLabel(en, { ...base, kind: "desktop", browser: "Polaris Desktop", machine: "DESKTOP-1" })).toBe(
            "Polaris desktop on Windows - DESKTOP-1"
        );
        expect(sealedDeviceLabel(en, { ...base, kind: "mobile", browser: "Polaris Mobile", os: null })).toBe("Polaris phone app");
        expect(sealedDeviceLabel(en, { ...base, os: null })).toBe("Brave");
        expect(sealedDeviceLabel(es, base)).toBe("Brave en Windows");
        expect(sealedDeviceLabel(es, { ...base, kind: "desktop", browser: "Polaris Desktop", os: null })).toBe("Polaris escritorio");
    });

    it("says which session it is, or that its session ended", () => {
        expect(sealedDeviceWhere(en, { ...base, session: { name: "Pegasus", country: "ES" } })).toBe("Session Pegasus - ES");
        expect(sealedDeviceWhere(en, { ...base, session: { name: "Pegasus", country: null } })).toBe("Session Pegasus");
        expect(sealedDeviceWhere(es, { ...base, sessionEnded: true })).toBe("Sesión cerrada");
        expect(sealedDeviceWhere(en, base)).toBeNull();
    });
});
