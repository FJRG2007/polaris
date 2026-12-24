/**
 * The gate in front of a published note.
 *
 * One place, for the same reason the snippet gate is one place: the page is not
 * the only thing a token reaches, and the moment there are two entrances there
 * are two chances for one of them to forget the password. Anything that serves a
 * published note asks this first.
 *
 * The order is the one every public link in Polaris uses: exists, still usable,
 * address rules, fraud check, then the password. Each refusal comes back as a
 * word rather than a sentence, so the caller decides what a visitor is told - and
 * what they are told is the same whatever the reason, because a page that
 * distinguishes "never existed" from "expired" answers a question somebody
 * probing links wanted answered.
 */

import { cookies } from "next/headers";
import { loadEnv } from "@polaris/config";
import { clientIp } from "@/lib/request-context";
import { dymoIpAllowed } from "@/lib/dymo-service";
import { checkLink } from "@/lib/link-guards";
import { linkDenialMessage } from "@/lib/link-denial";
import {
    noteUnlockCookie,
    resolveNoteShareByToken,
    verifyNoteUnlock,
    type NoteShareRecord
} from "@/lib/notes/share-service";

export type NoteShareGate =
    { ok: true; share: NoteShareRecord } | { ok: false; status: number; reason: string };

/** Why a gate refused, in words the visitor can act on and in their language. */
export async function noteDenialMessage(reason: string): Promise<string> {
    return linkDenialMessage(reason);
}

export async function gateNoteShareRequest(token: string): Promise<NoteShareGate> {
    const share = await resolveNoteShareByToken(token);
    if (!share) return { ok: false, status: 404, reason: "not_found" };

    const ip = await clientIp();
    const checked = await checkLink(
        {
            limits: {
                revokedAt: share.revokedAt,
                startsAt: share.startsAt,
                expiresAt: share.expiresAt,
                maxUses: share.maxViews,
                useCount: share.viewCount
            },
            rules: share,
            guards: share
        },
        ip
    );
    if (!checked.ok) {
        const gone = ["revoked", "expired", "exhausted"].includes(checked.reason);
        const status = gone ? 410 : checked.reason === "sign_in_required" ? 401 : 403;
        return { ok: false, status, reason: checked.reason };
    }

    // The owning organization's level, read now rather than when the link was
    // made, so tightening it stops the link and loosening it brings it back.
    const { linkStillAllowed } = await import("@/lib/external-sharing");
    if (!(await linkStillAllowed(share.note?.space?.orgId, share))) {
        return { ok: false, status: 403, reason: "sharing_blocked" };
    }

    // Fraud check. A no-op unless the integration is on, and it fails open.
    if (!(await dymoIpAllowed(ip)).allowed) return { ok: false, status: 403, reason: "ip_flagged" };

    if (share.passwordHash) {
        const solved = (await cookies()).get(noteUnlockCookie(share.id))?.value;
        if (
            !verifyNoteUnlock(share.id, solved, share.passwordHash, loadEnv().POLARIS_AUTH_SECRET)
        ) {
            return { ok: false, status: 401, reason: "password_required" };
        }
    }

    return { ok: true, share };
}
