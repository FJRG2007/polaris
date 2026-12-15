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
 * Whether signing `userId` out of this browser loses history. A browser with no
 * device for the account loses none. When the server cannot be asked the answer is
 * yes, because asking the reader once is cheaper than erasing their history
 * unasked; a backup that cannot be read counts as none for the same reason.
 */
export async function signOutLosesHistory(
    userId: string,
    sources: SignOutSources = pageSources()
): Promise<boolean> {
    const device = sources.deviceHere(userId);
    if (!device) return false;
    const [risk, backup] = await Promise.all([
        sources.risk(device).catch(() => null),
        sources.backup().catch(() => false)
    ]);
    if (!risk) return !backup;
    return losesHistory({
        holdsDevice: true,
        sealedHistory: risk.sealedGroups,
        otherDevices: risk.otherDevices,
        backup
    });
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
