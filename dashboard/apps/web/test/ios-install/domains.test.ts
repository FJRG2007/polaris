import * as asn1 from "asn1js";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ relatedOrigins: async () => ({ hosts: [] }) }));

import { parsePlist } from "@/lib/ios-install/apple-files";
import { associationFile, publicHosts, signingEntitlements } from "@/lib/ios-install/domains";

/** A provisioning profile: a CMS envelope around a property list. */
function profile(entitlements: string): string {
    const xml = `<plist version="1.0"><dict><key>Entitlements</key><dict>${entitlements}</dict></dict></plist>`;
    const explicit = (value: unknown) =>
        new asn1.Constructed({ idBlock: { tagClass: 3, tagNumber: 0 }, value: [value as never] });
    const oid = (value: string) => new asn1.ObjectIdentifier({ value });
    const content = new asn1.Sequence({
        value: [oid("1.2.840.113549.1.7.1"), explicit(new asn1.OctetString({ valueHex: Buffer.from(xml) }))]
    });
    const signed = new asn1.Sequence({
        value: [new asn1.Integer({ value: 1 }), new asn1.Set({ value: [] }), content]
    });
    const outer = new asn1.Sequence({ value: [oid("1.2.840.113549.1.7.2"), explicit(signed)] });
    return Buffer.from(outer.toBER()).toString("base64");
}

describe("associated domains of the signed app", () => {
    it("keeps only names iOS can fetch from, without ports", () => {
        expect(
            publicHosts(["b.example.com", "a.example.com:8443", "192.168.1.2", "localhost", "b.example.com"])
        ).toEqual(["a.example.com", "b.example.com"]);
    });

    it("signs the profile's entitlements with these hosts in place of the wildcard", () => {
        const signed = signingEntitlements(
            profile(
                "<key>application-identifier</key><string>TEAM123456.app.polaris.mobile</string>" +
                    "<key>get-task-allow</key><false/>" +
                    "<key>com.apple.developer.associated-domains</key><string>*</string>"
            ),
            ["polaris.example.com"]
        );
        expect(parsePlist(signed!)).toEqual({
            "application-identifier": "TEAM123456.app.polaris.mobile",
            "get-task-allow": false,
            "com.apple.developer.associated-domains": ["webcredentials:polaris.example.com"]
        });
    });

    it("leaves a profile without the capability as it is", () => {
        expect(signingEntitlements(profile("<key>get-task-allow</key><false/>"), ["polaris.example.com"])).toBeNull();
    });

    it("names the team and app in the association file", () => {
        expect(associationFile("TEAM123456")).toEqual({
            webcredentials: { apps: ["TEAM123456.app.polaris.mobile"] }
        });
    });
});
