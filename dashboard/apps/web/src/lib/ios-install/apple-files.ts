/**
 * The files Apple's formats ask for, as pure functions: the plists iOS posts and
 * reads, the signed envelope around them, and the certificate request.
 *
 * - Profile Service (a device hands over its UDID over the air):
 *   https://developer.apple.com/library/archive/documentation/NetworkingInternet/Conceptual/iPhoneOTAConfiguration/profile-service/profile-service.html
 * - Manifest for `itms-services` installs:
 *   https://support.apple.com/guide/deployment/distribute-proprietary-in-house-apps-depce7cefc4d/web
 * - CMS SignedData (RFC 5652) and PKCS#10 (RFC 2986).
 */

import * as asn1 from "asn1js";
import { XMLParser } from "fast-xml-parser";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";

const OID_SIGNED_DATA = "1.2.840.113549.1.7.2";
const OID_SHA256_RSA = "1.2.840.113549.1.1.11";
const OID_COMMON_NAME = "2.5.4.3";

export type PlistValue = string | number | boolean | readonly PlistValue[] | { [key: string]: PlistValue };

type XmlNode = Record<string, unknown>;

function tagOf(node: XmlNode): string {
    return Object.keys(node).find((key) => key !== ":@") ?? "";
}

function textOf(nodes: XmlNode[]): string {
    return nodes.map((node) => (typeof node["#text"] === "string" ? node["#text"] : "")).join("");
}

function elements(nodes: XmlNode[]): XmlNode[] {
    return nodes.filter((node) => tagOf(node) !== "#text");
}

function valueOf(node: XmlNode): PlistValue {
    const tag = tagOf(node);
    const children = (node[tag] ?? []) as XmlNode[];
    if (tag === "true") return true;
    if (tag === "false") return false;
    if (tag === "integer" || tag === "real") return Number(textOf(children));
    if (tag === "array") return elements(children).map(valueOf);
    if (tag === "dict") {
        const entries = elements(children);
        const out: [string, PlistValue][] = [];
        for (let index = 0; index + 1 < entries.length; index += 2) {
            const key = entries[index]!;
            if (tagOf(key) !== "key") throw new Error("not a plist");
            out.push([textOf(key["key"] as XmlNode[]), valueOf(entries[index + 1]!)]);
        }
        return Object.fromEntries(out);
    }
    // string, date (ISO 8601 text) and data (base64 text).
    return textOf(children);
}

/** An XML property list. Refuses anything declaring entities of its own. */
export function parsePlist(xml: string): PlistValue {
    if (xml.includes("<!ENTITY")) throw new Error("not a plist");
    const parsed = new XMLParser({
        preserveOrder: true,
        parseTagValue: false,
        ignoreDeclaration: true,
        ignorePiTags: true
    }).parse(xml, true) as XmlNode[];
    const plist = parsed.find((node) => tagOf(node) === "plist");
    const root = elements((plist?.["plist"] as XmlNode[] | undefined) ?? [])[0];
    if (!root) throw new Error("not a plist");
    return valueOf(root);
}

function children(block: unknown): unknown[] {
    return (block as { valueBlock?: { value?: unknown[] } } | undefined)?.valueBlock?.value ?? [];
}

/**
 * The content of a CMS SignedData envelope: what iOS posts to a Profile Service,
 * and what a provisioning profile is. BER with indefinite lengths and split
 * octet strings is normal here. The signature is not checked: nothing is trusted
 * for it (the enrollment link is what says whose device this is).
 */
export function cmsContent(der: Uint8Array): Buffer {
    const { offset, result } = asn1.fromBER(Uint8Array.from(der));
    if (offset === -1) throw new Error("not a CMS envelope");
    const [type, content] = children(result);
    if (!(type instanceof asn1.ObjectIdentifier) || type.valueBlock.toString() !== OID_SIGNED_DATA) {
        throw new Error("not a CMS envelope");
    }
    const signedData = children(content)[0];
    const encapsulated = children(signedData)[2];
    const octets = children(children(encapsulated)[1])[0];
    if (!(octets instanceof asn1.OctetString)) throw new Error("the envelope holds nothing");
    return Buffer.from(octets.getValue());
}

/** A fresh RSA 2048 key and the request Apple signs into a certificate. */
export function certificateRequest(commonName: string): { keyPem: string; csrPem: string } {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const spki = publicKey.export({ type: "spki", format: "der" });
    const attribute = new asn1.Sequence({
        value: [
            new asn1.ObjectIdentifier({ value: OID_COMMON_NAME }),
            new asn1.Utf8String({ value: commonName })
        ]
    });
    const info = new asn1.Sequence({
        value: [
            new asn1.Integer({ value: 0 }),
            new asn1.Sequence({ value: [new asn1.Set({ value: [attribute] })] }),
            asn1.fromBER(Uint8Array.from(spki)).result,
            new asn1.Constructed({ idBlock: { tagClass: 3, tagNumber: 0 }, value: [] })
        ]
    });
    const signature = sign("sha256", Buffer.from(info.toBER()), privateKey);
    const request = new asn1.Sequence({
        value: [
            info,
            new asn1.Sequence({
                value: [new asn1.ObjectIdentifier({ value: OID_SHA256_RSA }), new asn1.Null()]
            }),
            new asn1.BitString({ valueHex: Uint8Array.from(signature) })
        ]
    });
    const body = Buffer.from(request.toBER()).toString("base64").match(/.{1,64}/g)!.join("\n");
    return {
        keyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        csrPem: `-----BEGIN CERTIFICATE REQUEST-----\n${body}\n-----END CERTIFICATE REQUEST-----\n`
    };
}

function escapeXml(value: string): string {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}

function plist(body: string): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${body}
</plist>
`;
}

const string = (value: string): string => `<string>${escapeXml(value)}</string>`;

/** The `.mobileconfig` that makes iOS post the device's UDID to `callbackUrl`. */
export function enrollmentProfile(input: {
    callbackUrl: string;
    name: string;
    description: string;
    uuid?: string;
}): string {
    const uuid = input.uuid ?? randomUUID().toUpperCase();
    return plist(`<dict>
<key>PayloadContent</key>
<dict>
<key>URL</key>${string(input.callbackUrl)}
<key>DeviceAttributes</key>
<array><string>UDID</string><string>PRODUCT</string><string>VERSION</string></array>
</dict>
<key>PayloadOrganization</key>${string("Polaris")}
<key>PayloadDisplayName</key>${string(input.name)}
<key>PayloadDescription</key>${string(input.description)}
<key>PayloadIdentifier</key>${string("app.polaris.mobile.enroll")}
<key>PayloadUUID</key>${string(uuid)}
<key>PayloadVersion</key><integer>1</integer>
<key>PayloadType</key>${string("Profile Service")}
</dict>`);
}

/** The manifest an `itms-services` link points at. */
export function installManifest(input: {
    ipaUrl: string;
    bundleIdentifier: string;
    version: string;
    title: string;
}): string {
    return plist(`<dict>
<key>items</key>
<array>
<dict>
<key>assets</key>
<array>
<dict><key>kind</key>${string("software-package")}<key>url</key>${string(input.ipaUrl)}</dict>
</array>
<key>metadata</key>
<dict>
<key>bundle-identifier</key>${string(input.bundleIdentifier)}
<key>bundle-version</key>${string(input.version)}
<key>kind</key>${string("software")}
<key>title</key>${string(input.title)}
</dict>
</dict>
</array>
</dict>`);
}

export function installLink(manifestUrl: string): string {
    return `itms-services://?action=download-manifest&url=${encodeURIComponent(manifestUrl)}`;
}
