/**
 * An administrator's answer to a suspected breach of this server, run from
 * Admin > Security with no terminal (docs/incident-response.md, playbook 3):
 *
 * - **End every browser session but the administrator's own.** Sessions are rows
 *   holding a random token; a copy of the database, or of the auth secret that
 *   signs the cookie, is only worth something while those rows stand. Deleting
 *   them makes every stolen cookie worthless at once. App sign-ins and API keys
 *   are stored as hashes, so a copy of the database does not hold them; they are
 *   left alone and each owner can end their own.
 * - **End every extension connection**, which is a browser session by another name.
 * - **Forget every remembered browser**, so the next sign-in asks for the second
 *   factor again: a pass lifted from a backup no longer skips it.
 * - **Tell every account**, in the app, what happened and what to do, with the
 *   administrator's own words when given: a critical announcement, on the bell
 *   and as a banner on every page.
 *
 * What it does not rotate, stated so nobody believes otherwise: the instance's
 * auth secret and master key live in the environment the installer wrote, and
 * rotating them means re-sealing everything sealed under them (VULN-0059). The
 * encrypted-chat key log's signing key is not re-keyed here either: a hand-over
 * signed by a leaked key proves nothing, so the only honest re-key after a leak
 * is the reset every browser is asked to confirm (docs/chat-e2ee-mls.md).
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import { createAnnouncement } from "@/lib/announcements/service";
import { revokeExtensionSessions } from "@/lib/extension/sessions";

/** Connection owners read per page, so an instance of any size is walked in bounded pages. */
const NOTICE_PAGE = 500;

/** better-auth's prefix for a remembered-browser pass (`@polaris/auth` two-factor). */
const TRUST_PREFIX = "trust-device-";

export interface BreachChoice {
    readonly endSessions: boolean;
    readonly forgetTrusted: boolean;
    readonly notifyUsers: boolean;
    /** The administrator's own words for the notice; the standard sentence when null. */
    readonly message: string | null;
}

export interface BreachOutcome {
    readonly sessionsEnded: number;
    readonly connectionsEnded: number;
    readonly trustedForgotten: number;
    readonly usersNotified: number;
}

/** End every live extension connection, account by account, so the vault
 *  clients each one let in end with it (`revokeExtensionSessions`). */
async function endEveryConnection(now: Date): Promise<number> {
    let ended = 0;
    for (;;) {
        const owners = await prisma.extensionSession.findMany({
            where: { revokedAt: null },
            select: { userId: true },
            distinct: ["userId"],
            take: NOTICE_PAGE
        });
        const before = ended;
        for (const { userId } of owners) ended += await revokeExtensionSessions(userId, now);
        // Nothing ended on a full page means nothing more will: stop rather than spin.
        if (owners.length === 0 || ended === before) return ended;
    }
}

/**
 * Tell every account through an administrator announcement: critical, so it
 * reaches every bell whatever a reader's rules say, with a banner on every page
 * until it is ended from Admin > Announcements. Delivery runs on the
 * announcements clock, so an instance of any size is walked in the background.
 */
async function noticeEveryone(adminId: string, message: string | null, now: Date): Promise<number> {
    const t = await getTranslations("notices");
    const row = await createAnnouncement(
        adminId,
        {
            kind: "announcement",
            template: "incident",
            localized: false,
            severity: "critical",
            title: t("breachNotice.title"),
            body: message ?? t("breachNotice.body"),
            details: "",
            linkUrl: "/account/security",
            linkLabel: t("breachNotice.link"),
            audience: { everyone: true, roleIds: [], groupIds: [], orgIds: [], userIds: [] },
            sendNotice: true,
            showBanner: true,
            startsAt: null,
            endsAt: null,
            windowStart: null,
            windowEnd: null,
            leadMinutes: null,
            affected: [],
            notifySteps: false
        },
        now
    );
    return row.reach;
}

export async function respondToBreach(
    adminId: string,
    adminSessionId: string,
    choice: BreachChoice,
    now = new Date()
): Promise<BreachOutcome> {
    const sessions = choice.endSessions
        ? await prisma.session.deleteMany({ where: { id: { not: adminSessionId } } })
        : { count: 0 };
    const connectionsEnded = choice.endSessions ? await endEveryConnection(now) : 0;
    const trusted = choice.forgetTrusted
        ? await prisma.$transaction([
              prisma.verification.deleteMany({ where: { identifier: { startsWith: TRUST_PREFIX } } }),
              prisma.trustedDevice.deleteMany({})
          ])
        : [{ count: 0 }];
    const usersNotified = choice.notifyUsers ? await noticeEveryone(adminId, choice.message, now) : 0;

    const outcome: BreachOutcome = {
        sessionsEnded: sessions.count,
        connectionsEnded,
        trustedForgotten: trusted[0]?.count ?? 0,
        usersNotified
    };
    await recordAudit({
        actorId: adminId,
        action: "admin.security.breach-response",
        metadata: { ...outcome, customMessage: choice.message !== null }
    });
    return outcome;
}
