/**
 * Associated domains for the iPhone app signed here: with every public host of
 * this Polaris in its `webcredentials:` entitlement, and this Polaris naming the
 * app in `/.well-known/apple-app-site-association`, a passkey opens natively in
 * the app (`mobile/ios/Polaris/AppPasskey.swift`). Only a paid Apple Developer
 * account can sign this.
 */

import { IOS_BUNDLE } from "./shared";
import { secureOrigin } from "./status";
import { cmsContent, parsePlist } from "./apple-files";

const ENTITLEMENT = "com.apple.developer.associated-domains";
const MAX_HOSTS = 100;

type Plist = ReturnType<typeof parsePlist>;

/** The names iOS can fetch the association file from: public hosts on HTTPS, not IPs or bare names. */
export function publicHosts(hosts: readonly string[]): string[] {
    const names = hosts.flatMap((host) => {
        const origin = secureOrigin(`https://${host}`);
        return origin ? [new URL(origin).hostname] : [];
    });
    return [...new Set(names)].sort().slice(0, MAX_HOSTS);
}

export async function associatedHosts(): Promise<string[]> {
    // Loaded on use: the auth server is heavy, and the routes importing this are public.
    const { relatedOrigins } = await import("@/lib/auth");
    return publicHosts((await relatedOrigins()).hosts);
}

/** What iOS reads to let the app use this host's passkeys. */
export function associationFile(teamId: string, bundle: string = IOS_BUNDLE) {
    return { webcredentials: { apps: [`${teamId}.${bundle}`] } };
}

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function xml(value: Plist): string {
    if (typeof value === "boolean") return value ? "<true/>" : "<false/>";
    if (typeof value === "number") return `<integer>${value}</integer>`;
    if (Array.isArray(value)) return `<array>${value.map(xml).join("")}</array>`;
    if (typeof value === "object")
        return `<dict>${Object.entries(value)
            .map(([key, entry]) => `<key>${escape(key)}</key>${xml(entry)}`)
            .join("")}</dict>`;
    return `<string>${escape(value)}</string>`;
}

/**
 * The entitlements to sign with: the profile's own, with the domain wildcard
 * replaced by these hosts. Null when the profile does not carry the capability,
 * so the app is signed exactly as the profile says.
 */
export function signingEntitlements(profileContent: string, hosts: readonly string[]): string | null {
    const profile = parsePlist(cmsContent(Buffer.from(profileContent, "base64")).toString("utf8"));
    const granted = (profile as { Entitlements?: Record<string, Plist> }).Entitlements;
    if (!granted || !(ENTITLEMENT in granted)) return null;
    const { [ENTITLEMENT]: _wildcard, ...rest } = granted;
    const entitlements: Record<string, Plist> = hosts.length
        ? { ...rest, [ENTITLEMENT]: hosts.map((host) => `webcredentials:${host}`) }
        : rest;
    return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">${xml(entitlements)}</plist>\n`;
}
