/**
 * What the page behind an invite link works out: the code after `#`, the link
 * that opens it in Polaris desktop, and which installers suit this computer.
 * Pure and client-safe, for the tests.
 */

import { parseSupportCode, type SupportCode } from "@polaris/core/support-protocol";

export type InviteOs = "windows" | "mac" | "linux" | "other";
export type InviteInstaller = "windows" | "macArm" | "macIntel" | "appImage" | "deb";

/** The nine digits after `#`, which the browser never sent to any server. */
export function codeFromHash(hash: string): SupportCode | null {
    return parseSupportCode(hash.replace(/^#/, ""));
}

/** The invite token from `?i=`, only when it is shaped like one. */
export function inviteFromSearch(search: string): string | null {
    const value = new URLSearchParams(search).get("i");
    return value && /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

/**
 * Opens Get help in Polaris desktop with this Polaris and the code filled in.
 * Null over plain http: the app reaches a Polaris it does not know only by https.
 */
export function helpDeepLink(
    origin: string,
    code: SupportCode,
    invite: string | null
): string | null {
    const { protocol, host } = new URL(origin);
    if (protocol !== "https:") return null;
    return `polaris://help/${host}/${code.rendezvous}${code.secret}${invite ? `?i=${invite}` : ""}`;
}

export function inviteOs(userAgent: string): InviteOs {
    if (/android|iphone|ipad|ipod/i.test(userAgent)) return "other";
    if (/windows/i.test(userAgent)) return "windows";
    if (/mac os x|macintosh/i.test(userAgent)) return "mac";
    if (/linux|x11/i.test(userAgent)) return "linux";
    return "other";
}

/** The installers offered for one system, as the terms `pickFileAcross` matches. */
export const INVITE_INSTALLERS: Readonly<
    Record<Exclude<InviteOs, "other">, readonly { key: InviteInstaller; has: readonly string[] }[]>
> = Object.freeze({
    windows: [{ key: "windows", has: ["polaris-setup.exe"] }],
    mac: [
        { key: "macArm", has: [".dmg", "arm64"] },
        { key: "macIntel", has: [".dmg", "x64"] }
    ],
    linux: [
        { key: "appImage", has: [".appimage"] },
        { key: "deb", has: [".deb"] }
    ]
});
