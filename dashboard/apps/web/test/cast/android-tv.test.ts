/**
 * The Android TV remote protocol: the messages built, the events read, the
 * pairing proof computed, and the certificate a TV is paired with.
 */

import { describe, expect, it } from "vitest";
import { createHash, createPrivateKey, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
    ANDROID_APPS,
    ANDROID_KEYS,
    androidScreenName,
    POLARIS_TV_APP,
    pairing,
    pairingSecret,
    readRemoteEvent,
    remoteMessage,
    rsaKeyOf
} from "@/lib/cast/android-tv";
import { selfSignedCertificate } from "@/lib/cast/x509";
import { decode, enc, firstBytes, firstUint, splitDelimited } from "@/lib/cast/protobuf";

const body = (framed: Buffer): Uint8Array => splitDelimited(framed).messages[0]!;
const text = (bytes: Uint8Array | null): string =>
    Buffer.from(bytes ?? new Uint8Array()).toString();

describe("x509", () => {
    const made = selfSignedCertificate("Polaris");
    const cert = new X509Certificate(made.certPem);

    it("makes a certificate that parses and names itself", () => {
        expect(cert.subject).toContain("CN=Polaris");
        expect(cert.issuer).toBe(cert.subject);
    });

    it("is signed by its own key", () => {
        expect(cert.verify(cert.publicKey)).toBe(true);
        expect(cert.checkPrivateKey(createPrivateKey(made.keyPem))).toBe(true);
    });

    it("is valid now and for years", () => {
        const now = Date.now();
        expect(new Date(cert.validFrom).getTime()).toBeLessThanOrEqual(now);
        expect(new Date(cert.validTo).getTime()).toBeGreaterThan(now + 5 * 365 * 24 * 3600 * 1000);
    });

    it("is different every time", () => {
        expect(selfSignedCertificate("Polaris").certPem).not.toBe(made.certPem);
    });
});

describe("pairing", () => {
    const clientKey = rsaKeyOf(selfSignedCertificate("Polaris").certPem);
    const serverKey = rsaKeyOf(selfSignedCertificate("tv").certPem);
    const tail = "a1b2";
    const hash = createHash("sha256")
        .update(clientKey.modulus)
        .update(clientKey.exponent)
        .update(serverKey.modulus)
        .update(serverKey.exponent)
        .update(Buffer.from(tail, "hex"))
        .digest();
    const code = `${hash[0]!.toString(16).padStart(2, "0")}${tail}`;

    it("reads the key of a certificate without a leading zero", () => {
        expect(clientKey.modulus.length).toBe(256);
        expect(clientKey.modulus[0]).not.toBe(0);
        expect(clientKey.exponent.toString("hex")).toBe("010001");
    });

    it("hashes both keys and the code's tail, and checks the first byte", () => {
        expect(pairingSecret(clientKey, serverKey, code)?.equals(hash)).toBe(true);
        expect(pairingSecret(clientKey, serverKey, code.toUpperCase())?.equals(hash)).toBe(true);
    });

    it("refuses a mistyped code before anything is sent", () => {
        const wrongFirst = ((hash[0]! + 1) & 0xff).toString(16).padStart(2, "0");
        expect(pairingSecret(clientKey, serverKey, `${wrongFirst}${tail}`)).toBeNull();
        expect(pairingSecret(clientKey, serverKey, "12345")).toBeNull();
        expect(pairingSecret(clientKey, serverKey, "12345g")).toBeNull();
    });

    it("frames its messages with the protocol version and a status", () => {
        const all = [
            pairing.request("Polaris"),
            pairing.options(),
            pairing.configuration(),
            pairing.secret(Buffer.alloc(32, 1))
        ];
        for (const framed of all) {
            const fields = decode(body(framed));
            expect(firstUint(fields, 1)).toBe(2);
            expect(firstUint(fields, 2)).toBe(200);
        }
    });

    it("sends the request under the service name the TV expects", () => {
        const inner = decode(firstBytes(decode(body(pairing.request("Polaris"))), 10)!);
        expect(text(firstBytes(inner, 1))).toBe("atvremote");
        expect(text(firstBytes(inner, 2))).toBe("Polaris");
    });

    it("asks for a six-symbol hexadecimal code", () => {
        const options = decode(firstBytes(decode(body(pairing.options())), 20)!);
        const encoding = decode(firstBytes(options, 1)!);
        expect(firstUint(encoding, 1)).toBe(3);
        expect(firstUint(encoding, 2)).toBe(6);
    });
});

describe("remote messages", () => {
    it("presses a key with a short press", () => {
        const inject = decode(
            firstBytes(decode(body(remoteMessage.key(ANDROID_KEYS.volume_up!))), 10)!
        );
        expect(firstUint(inject, 1)).toBe(24);
        expect(firstUint(inject, 2)).toBe(3);
    });

    it("opens an app by its link", () => {
        const launch = decode(
            firstBytes(decode(body(remoteMessage.appLink("https://www.youtube.com"))), 90)!
        );
        expect(text(firstBytes(launch, 1))).toBe("https://www.youtube.com");
    });

    it("answers a ping with its value", () => {
        expect(firstUint(decode(firstBytes(decode(body(remoteMessage.ping(7))), 9)!), 1)).toBe(7);
    });

    it("asks only for the features it can use", () => {
        const features = firstUint(
            decode(firstBytes(decode(body(remoteMessage.configure(0xffff))), 1)!),
            1
        )!;
        expect(features & ~(1 | 2 | 4 | 8 | 32 | 64 | 512)).toBe(0);
    });
});

describe("remote events", () => {
    const wrap = (field: number, inner: number[]) => Uint8Array.from(enc.message(field, inner));

    it("reads the TV's model", () => {
        const info = [...enc.string(1, "TCL 55C645"), ...enc.string(2, "TCL")];
        const event = readRemoteEvent(wrap(1, [...enc.uint(1, 619), ...enc.message(2, info)]));
        expect(event).toMatchObject({ type: "configure", model: "TCL 55C645", vendor: "TCL" });
    });

    it("reads power", () => {
        expect(readRemoteEvent(wrap(40, enc.uint(1, 1)))).toEqual({ type: "start", on: true });
        expect(readRemoteEvent(wrap(40, enc.uint(1, 0)))).toEqual({ type: "start", on: false });
    });

    it("reads the volume and the mute", () => {
        const event = readRemoteEvent(
            wrap(50, [...enc.uint(6, 100), ...enc.uint(7, 23), ...enc.uint(8, 1)])
        );
        expect(event).toEqual({ type: "volume", level: 23, max: 100, muted: true });
    });

    it("reads the open app", () => {
        const info = enc.string(12, "com.netflix.ninja");
        expect(readRemoteEvent(wrap(20, enc.message(1, info)))).toEqual({
            type: "app",
            app: "com.netflix.ninja",
            imeCounter: 0,
            fieldCounter: 0
        });
    });

    it("reads a ping, an error and anything else", () => {
        expect(readRemoteEvent(wrap(8, enc.uint(1, 5)))).toEqual({ type: "ping", value: 5 });
        expect(readRemoteEvent(wrap(3, enc.uint(1, 1)))).toEqual({ type: "error" });
        expect(readRemoteEvent(wrap(99, enc.uint(1, 1)))).toEqual({ type: "other" });
    });
});

describe("vocabulary", () => {
    it("maps every remote key Places speaks to an Android key code", async () => {
        const { TV_KEYS } = await import("@polaris-app/places/src/lib/tv-kinds");
        // The two only a Roku has.
        const missing = TV_KEYS.filter(
            (key) => !(key in ANDROID_KEYS) && !["replay", "find_remote"].includes(key)
        );
        expect(missing).toEqual([]);
    });

    it("has a package and a link for each app", () => {
        for (const app of ANDROID_APPS) {
            expect(app.pkg).toMatch(/^[a-z0-9_.]+$/);
            expect(app.link.length).toBeGreaterThan(5);
        }
    });

    it("opens Polaris TV by its package, and offers it to no TV by default", () => {
        const gradle = readFileSync(resolve(__dirname, "../../../../../tv/launcher/app/build.gradle"), "utf8");
        expect(gradle).toContain(`getOrElse('${POLARIS_TV_APP.pkg}')`);
        expect(POLARIS_TV_APP.link).toBe(`market://launch?id=${POLARIS_TV_APP.pkg}`);
        expect(ANDROID_APPS.some((app) => app.pkg === POLARIS_TV_APP.pkg)).toBe(false);
    });
});

describe("the screen a TV has in front", () => {
    it("names the screensaver and the home screen instead of their packages", () => {
        expect(androidScreenName("com.google.android.apps.tv.dreamx")).toBe("Screensaver");
        expect(androidScreenName("com.google.android.apps.tv.launcherx")).toBe("Home screen");
    });

    it("keeps the package of an app nothing names", () => {
        expect(androidScreenName("org.example.player")).toBe("org.example.player");
        expect(androidScreenName("constructor")).toBe("constructor");
    });
});
