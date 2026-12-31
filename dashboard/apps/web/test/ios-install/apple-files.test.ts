/** The formats exchanged with iOS and Apple: fixtures, no network. */

import * as asn1 from "asn1js";
import { describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createPublicKey, createVerify } from "node:crypto";
import { readDeviceAnswer } from "@/lib/ios-install/devices";
import {
    certificateRequest,
    cmsContent,
    enrollmentProfile,
    installLink,
    installManifest,
    parsePlist
} from "@/lib/ios-install/apple-files";

vi.mock("@polaris/db", () => ({ prisma: {} }));

const answer = (udid: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>PRODUCT</key><string>iPhone15,2</string>
<key>UDID</key><string>${udid}</string>
<key>VERSION</key><string>21A329</string>
</dict></plist>`;

/** A SignedData envelope the way iOS builds one, its content split in two. */
function envelope(content: string): Uint8Array {
    const bytes = Buffer.from(content);
    const part = (from: number, to: number) => new asn1.OctetString({ valueHex: Uint8Array.from(bytes.subarray(from, to)) });
    const split = new asn1.OctetString({ idBlock: { isConstructed: true }, value: [part(0, 40), part(40, bytes.length)] });
    const explicit = (value: asn1.AsnType) =>
        new asn1.Constructed({ idBlock: { tagClass: 3, tagNumber: 0 }, value: [value as never] });
    const signed = new asn1.Sequence({
        value: [
            new asn1.Integer({ value: 1 }),
            new asn1.Set({ value: [] }),
            new asn1.Sequence({
                value: [new asn1.ObjectIdentifier({ value: "1.2.840.113549.1.7.1" }), explicit(split)]
            })
        ]
    });
    const outer = new asn1.Sequence({
        value: [new asn1.ObjectIdentifier({ value: "1.2.840.113549.1.7.2" }), explicit(signed)]
    });
    return new Uint8Array(outer.toBER());
}

describe("a device's enrollment answer", () => {
    it("is read out of its signed envelope", () => {
        const read = readDeviceAnswer(envelope(answer("00008120-000a1b2c3d4e001e")));
        expect(read).toEqual({ UDID: "00008120-000A1B2C3D4E001E", PRODUCT: "iPhone15,2", VERSION: "21A329" });
    });

    it("is refused unsigned, with a bad UDID, or declaring entities", () => {
        expect(() => readDeviceAnswer(Buffer.from(answer("00008120-000A1B2C3D4E001E")))).toThrow();
        expect(() => readDeviceAnswer(envelope(answer("not-a-udid")))).toThrow();
        expect(() => parsePlist('<!DOCTYPE x [<!ENTITY a "b">]><plist><string>&a;</string></plist>')).toThrow();
    });

    it("needs the signed-data type", () => {
        const other = new asn1.Sequence({ value: [new asn1.ObjectIdentifier({ value: "1.2.840.113549.1.7.1" })] });
        expect(() => cmsContent(new Uint8Array(other.toBER()))).toThrow();
    });
});

describe("what iOS is handed", () => {
    it("asks for the UDID at the callback address", () => {
        const profile = parsePlist(
            enrollmentProfile({
                callbackUrl: "https://polaris.example.com/cb?t=a&b=1",
                name: "Enroll <this>",
                description: "d",
                uuid: "00000000-0000-0000-0000-000000000000"
            })
        ) as Record<string, unknown>;
        expect(profile["PayloadType"]).toBe("Profile Service");
        expect(profile["PayloadDisplayName"]).toBe("Enroll <this>");
        expect(profile["PayloadContent"]).toEqual({
            URL: "https://polaris.example.com/cb?t=a&b=1",
            DeviceAttributes: ["UDID", "PRODUCT", "VERSION"]
        });
    });

    it("lists the app in the install manifest", () => {
        const manifest = parsePlist(
            installManifest({
                ipaUrl: "https://polaris.example.com/ipa?t=x",
                bundleIdentifier: "app.polaris.mobile",
                version: "0.1.6",
                title: "Polaris"
            })
        ) as { items: Array<{ assets: unknown; metadata: Record<string, string> }> };
        expect(manifest.items[0]!.assets).toEqual([
            { kind: "software-package", url: "https://polaris.example.com/ipa?t=x" }
        ]);
        expect(manifest.items[0]!.metadata["bundle-identifier"]).toBe("app.polaris.mobile");
        expect(installLink("https://polaris.example.com/m?t=a.b")).toBe(
            "itms-services://?action=download-manifest&url=https%3A%2F%2Fpolaris.example.com%2Fm%3Ft%3Da.b"
        );
    });
});

describe("the certificate request", () => {
    it("is a PKCS#10 request signed by the key it names", () => {
        const { keyPem, csrPem } = certificateRequest("Polaris");
        const der = Buffer.from(csrPem.replace(/-----[^-]+-----|\s/g, ""), "base64");
        const [info, , signature] = (asn1.fromBER(Uint8Array.from(der)).result as asn1.Sequence).valueBlock.value;
        const verify = createVerify("sha256").update(Buffer.from(info!.toBER()));
        const bits = Buffer.from((signature as asn1.BitString).valueBlock.valueHexView);
        expect(verify.verify(createPublicKey(keyPem), bits)).toBe(true);
    });

    it("is one openssl accepts", () => {
        let output: string;
        try {
            output = execFileSync("openssl", ["req", "-noout", "-verify", "-subject"], {
                windowsHide: true,
                input: certificateRequest("Polaris").csrPem,
                encoding: "utf8",
                stdio: ["pipe", "pipe", "pipe"]
            });
        } catch (caught) {
            // No openssl on this machine: the check above still holds.
            if ((caught as NodeJS.ErrnoException).code === "ENOENT") return;
            throw caught;
        }
        expect(output).toContain("Polaris");
    });
});
