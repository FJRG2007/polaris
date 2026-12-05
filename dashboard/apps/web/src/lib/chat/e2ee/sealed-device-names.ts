/**
 * What each encrypted-chat device is, for the account's own device list
 * (`account/sessions/sealed-devices-card.tsx`).
 *
 * A device id is a random code the device made for itself, so "Device 69711049"
 * is all a row could say, and nobody can tell their phone from their laptop by
 * it. The sign-in that registered the device can: every `MlsDevice` keeps the id
 * of that session, and the session list already reads what its client is - so a
 * row is named by the session it came with, while that session is live.
 *
 * In order:
 *  1. The session the device is bound to (`MlsDevice.sessionId`), when it is
 *     still signed in: its reading, its name and its country, exactly as the
 *     session list shows them.
 *  2. A device bound to no session (registered before the column) whose
 *     recorded client matches exactly one live session's: that session. Two
 *     that match are two candidates and neither is named - a wrong name on a
 *     security screen is worse than none.
 *  3. What the device said it was when it registered (`MlsDevice.userAgent`),
 *     for one whose session has ended. Its session is gone, so nothing about
 *     where it is now is said.
 *  4. Nothing: an older device with neither keeps its code as its name.
 *
 * Every field here is one the session list already shows the same reader: the
 * reading of a user-agent, a session's name, its country and the computer name
 * Polaris Desktop reported. The address is not carried, and neither is the raw
 * user-agent, which goes no further than this module.
 */

import type { NamespaceTranslator } from "@/lib/i18n/types";
import { describeClient, POLARIS_DESKTOP, POLARIS_MOBILE, type ClientReading } from "@polaris/core";

/** What kind of thing a device is, for its icon and its wording. */
export type SealedDeviceKind = "mobile" | "desktop" | "browser";

/** What a device row says it is. */
export interface SealedDeviceIdentity {
    kind: SealedDeviceKind;
    /** "Brave", or the app's own name for the two Polaris apps. */
    browser: string;
    /** "Windows"; null where the client named none the reading recognized. */
    os: string | null;
    /** The computer name Polaris Desktop reported for the matched session. */
    machine: string | null;
    /** The live session this device was matched to, as the session list names it. */
    session: { name: string; country: string | null } | null;
    /** Whether the device was bound to a session that has since ended. */
    sessionEnded: boolean;
}

/** A device as stored: the session it came with, and what it said it was. */
export interface SealedDeviceSource {
    readonly device: string;
    readonly sessionId: string | null;
    readonly userAgent: string | null;
    readonly userAgentBrands: string | null;
    readonly userAgentPlatform: string | null;
}

/** The part of a session row this needs (`SessionView` satisfies it). */
export interface SessionIdentitySource {
    readonly id: string;
    readonly name: string;
    readonly browser: string;
    readonly os: string;
    readonly country: string | null;
    readonly deviceName: string | null;
    readonly approval?: string;
}

/** What core answers when a user-agent named nothing it recognized. */
const UNKNOWN_BROWSERS: ReadonlySet<string> = new Set(["Unknown browser", "Browser"]);
const UNKNOWN_OS = "Unknown OS";

const kindOf = (browser: string): SealedDeviceKind =>
    browser === POLARIS_MOBILE ? "mobile" : browser === POLARIS_DESKTOP ? "desktop" : "browser";

/** A reading as a row's identity, or null when it recognized neither half. */
function fromReading(
    browser: string,
    os: string,
    rest: Pick<SealedDeviceIdentity, "machine" | "session" | "sessionEnded">
): SealedDeviceIdentity | null {
    const knownOs = os && os !== UNKNOWN_OS ? os : null;
    if (UNKNOWN_BROWSERS.has(browser) && !knownOs) return null;
    return { kind: kindOf(browser), browser, os: knownOs, ...rest };
}

function recordedReading(source: SealedDeviceSource): ClientReading | null {
    if (!source.userAgent) return null;
    return describeClient(source.userAgent, source.userAgentBrands, source.userAgentPlatform);
}

const fromSession = (session: SessionIdentitySource) =>
    fromReading(session.browser, session.os, {
        machine: session.deviceName?.trim() || null,
        session: { name: session.name, country: session.country },
        sessionEnded: false
    });

/** One device's identity; see the module comment for the order. */
export function identifySealedDevice(
    source: SealedDeviceSource,
    sessions: readonly SessionIdentitySource[]
): SealedDeviceIdentity | null {
    // A sign-in still waiting for approval is not yet the account's to name a device after.
    const live = sessions.filter((session) => session.approval !== "pending");
    if (source.sessionId) {
        const bound = live.find((session) => session.id === source.sessionId);
        if (bound) return fromSession(bound);
    }
    const recorded = recordedReading(source);
    if (!recorded) return null;
    if (!source.sessionId) {
        const same = live.filter((session) => session.browser === recorded.browser && session.os === recorded.os);
        if (same.length === 1) return fromSession(same[0]!);
    }
    return fromReading(recorded.browser, recorded.os, {
        machine: null,
        session: null,
        sessionEnded: source.sessionId !== null
    });
}

/** Every device's identity, by device id; a device with none is absent. */
export function identifySealedDevices(
    sources: readonly SealedDeviceSource[],
    sessions: readonly SessionIdentitySource[]
): Map<string, SealedDeviceIdentity> {
    const named = new Map<string, SealedDeviceIdentity>();
    for (const source of sources) {
        const identity = identifySealedDevice(source, sessions);
        if (identity) named.set(source.device, identity);
    }
    return named;
}

type Words = NamespaceTranslator<"accountSecurity">;

/** "Polaris for Android", "Polaris desktop on Windows - DESKTOP-1", "Brave on Windows". */
export function sealedDeviceLabel(t: Words, identity: SealedDeviceIdentity): string {
    const { os } = identity;
    const base =
        identity.kind === "mobile"
            ? os
                ? t("sessions.sealed.kind.mobile", { os })
                : t("sessions.sealed.kind.mobileBare")
            : identity.kind === "desktop"
              ? os
                  ? t("sessions.sealed.kind.desktop", { os })
                  : t("sessions.sealed.kind.desktopBare")
              : os
                ? t("sessions.sealed.kind.browser", { browser: identity.browser, os })
                : identity.browser;
    return identity.machine ? t("sessions.sealed.kind.named", { label: base, machine: identity.machine }) : base;
}

/** "Pegasus - ES" for a matched session, "Signed out" for one that ended, else null. */
export function sealedDeviceWhere(t: Words, identity: SealedDeviceIdentity): string | null {
    if (identity.session) {
        const { name, country } = identity.session;
        return country ? t("sessions.sealed.kind.sessionIn", { name, country }) : t("sessions.sealed.kind.session", { name });
    }
    return identity.sessionEnded ? t("sessions.sealed.kind.sessionEnded") : null;
}
