/**
 * Whether signing this browser out would cost the account its sealed chat
 * history, so the sign-out asks first - and only then.
 *
 * Each device holds its own keys, so history survives a sign-out when another
 * device of the account is in use (any of them hands it to a new device) or when a
 * backup can bring it back (a recovery code, a password or a passkey lock). History
 * is lost only when this browser is the last holder, nothing backs it up, and there
 * is sealed history to lose. Anything else signs out without a word.
 */

import { z } from "zod";
import { existingBrowserDeviceId } from "./mls-browser";

/** What the server answers to `sign-out-risk`. */
const serverRisk = z.object({ otherDevices: z.number().int().min(0), sealedGroups: z.boolean() });

export interface SignOutFacts {
    /** This browser holds a device (and so keys) for the account. */
    readonly holdsDevice: boolean;
    /** The account is in a sealed conversation. */
    readonly sealedHistory: boolean;
    /** Other devices of the account in use. */
    readonly otherDevices: number;
    /** A recovery code, password lock or passkey lock exists. */
    readonly backup: boolean;
}

export type SignOutRisk = "loses" | "unknown" | "none";

/** Longest either lookup is waited on: past it the answer is unknown and the reader is asked. */
export const RISK_DEADLINE_MS = 5_000;

/** `work`, or `fallback` when it fails or does not settle within the deadline. */
function bounded<T>(work: () => Promise<T>, fallback: T): Promise<T> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(fallback), RISK_DEADLINE_MS);
        work()
            .catch(() => fallback)
            .then((value) => {
                clearTimeout(timer);
                resolve(value);
            });
    });
}

/** The whole rule. */
export function losesHistory(facts: SignOutFacts): boolean {
    return facts.holdsDevice && facts.sealedHistory && facts.otherDevices === 0 && !facts.backup;
}

/** Where the facts come from. Injected by tests; the app uses the page's own. */
export interface SignOutSources {
    deviceHere(userId: string): string | null;
    risk(device: string): Promise<{ otherDevices: number; sealedGroups: boolean } | null>;
    backup(): Promise<boolean>;
}

/**
 * What signing `userId` out of this browser risks: `"loses"` when the server
 * confirms this browser is the last holder of sealed history and nothing backs it
 * up, `"unknown"` when the server cannot be asked and no backup is known, else
 * `"none"`. A browser with no device for the account risks nothing. Unknown still
 * asks, because asking the reader once is cheaper than erasing their history
 * unasked; a backup that cannot be read counts as none for the same reason.
 */
export async function signOutRisk(
    userId: string,
    sources: SignOutSources = pageSources()
): Promise<SignOutRisk> {
    const device = sources.deviceHere(userId);
    if (!device) return "none";
    const [risk, backup] = await Promise.all([
        bounded(() => sources.risk(device), null),
        bounded(() => sources.backup(), false)
    ]);
    if (!risk) return backup ? "none" : "unknown";
    const loses = losesHistory({
        holdsDevice: true,
        sealedHistory: risk.sealedGroups,
        otherDevices: risk.otherDevices,
        backup
    });
    return loses ? "loses" : "none";
}

/** Whether signing `userId` out of this browser should ask first (`signOutRisk` is not none). */
export async function signOutLosesHistory(
    userId: string,
    sources: SignOutSources = pageSources()
): Promise<boolean> {
    return (await signOutRisk(userId, sources)) !== "none";
}

function pageSources(): SignOutSources {
    return {
        deviceHere: existingBrowserDeviceId,
        risk: async (device) => {
            const response = await fetch("/api/e2ee/mls", {
                method: "POST",
                headers: { "content-type": "application/json" },
                credentials: "same-origin",
                body: JSON.stringify({ op: "sign-out-risk", device })
            });
            // Sealed chat not served on this install: nothing sealed to lose.
            if (response.status === 404) return { otherDevices: 0, sealedGroups: false };
            if (!response.ok) return null;
            const parsed = serverRisk.safeParse(await response.json().catch(() => null));
            return parsed.success ? parsed.data : null;
        },
        backup: async () => {
            const { kitStatus } = await import("./recovery-kit-client");
            const status = await kitStatus();
            return (
                status.kind !== "none" &&
                (status.saved || status.locks.password || status.locks.passkey)
            );
        }
    };
}
