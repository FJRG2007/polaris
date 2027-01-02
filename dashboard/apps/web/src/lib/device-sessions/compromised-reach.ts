/**
 * What a lost device reaches beyond the account that reported it: the other
 * accounts signed in on the same device, and the organizations the reporter
 * belongs to. Called by `reportCompromisedDevice`; kept apart so each half can be
 * read, and tested, on its own.
 *
 * **Other accounts on the device.** A session is tied to the physical browser
 * and computer it lives in only by `SessionState.browserMark` and `machineMark`
 * (`./device-key` `requestDeviceMarks`), the HMAC of a random cookie the browser
 * holds and of the id Polaris Desktop claims. Two sessions carry the same mark
 * only when the same cookie jar or the same machine presented it, so only their
 * sessions on that device are ended: never the account's sessions anywhere else,
 * never its device blocked, nothing of it deleted. A session not seen since the
 * marks were recorded carries none and is not reached, which the screen says.
 * The account is told it was signed out there and why, never by whom.
 *
 * **Organizations.** Their owners and administrators are told a member reported
 * a device lost, at most once a day per member and organization, after the
 * response has gone. Tokens Polaris does not record the origin of are listed for the
 * reporter to review, never revoked on a guess, and the organization secrets the
 * reporter can read are listed with where to rotate them, never rotated here.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { afterResponse } from "@/lib/after-response";
import { createGate } from "@/lib/concurrency-gate";
import { recordAudit } from "@/lib/audit-service";
import { notify } from "@/lib/notifications/dispatch";
import { wordsFor } from "@/lib/notifications/notice-words";

/** At most this many sessions of other accounts are ended per press. */
const OTHER_SESSION_LIMIT = 500;
/** At most this many organizations, tokens and projects are looked at or listed. */
const ORG_LIMIT = 100;
const LIST_LIMIT = 100;
/** At most this many administrators are told per organization, the longest-standing first. */
const ORG_ADMIN_LIMIT = 200;
/** An organization told about a member's lost device is not told again by the same member for this long. */
const ORG_NOTICE_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const ORG_NOTICE_ACTION = "org.member.device-lost";
/** How many organizations, and how many notices, are worked on at once. */
const orgGate = createGate(4);
const noticeGate = createGate(8);

/** The org roles told about a lost device, beside the organization's owner. */
const ORG_ADMIN_ROLES = ["owner", "admin"];

/** The lost device's own rows: what its marks are read from. */
export interface LostDeviceRows {
    readonly sessionIds: readonly string[];
    readonly deviceKeys: readonly string[];
}

export interface DeviceMarkSet {
    readonly browserMarks: readonly string[];
    readonly machineMarks: readonly string[];
}

/**
 * The marks the lost device's sessions carry, less any the browser in hand
 * carries: the press is never made from the lost device, so a mark it shares
 * names this browser, and nothing here may reach it. Read before the device's
 * sessions are ended, since their state goes with them.
 */
export async function lostDeviceMarks(
    userId: string,
    currentSessionId: string,
    rows: LostDeviceRows
): Promise<DeviceMarkSet> {
    const where = [
        ...(rows.sessionIds.length ? [{ sessionId: { in: [...rows.sessionIds] } }] : []),
        ...(rows.deviceKeys.length ? [{ deviceKey: { in: [...rows.deviceKeys] } }] : [])
    ];
    if (where.length === 0) return { browserMarks: [], machineMarks: [] };
    const [states, here] = await Promise.all([
        prisma.sessionState.findMany({
            where: { userId, sessionId: { not: currentSessionId }, OR: where },
            select: { browserMark: true, machineMark: true },
            take: 500
        }),
        prisma.sessionState.findUnique({
            where: { sessionId: currentSessionId },
            select: { browserMark: true, machineMark: true }
        })
    ]);
    const pick = (key: "browserMark" | "machineMark") => [
        ...new Set(
            states
                .map((state) => state[key])
                .filter((mark): mark is string => !!mark && mark !== here?.[key])
        )
    ];
    return { browserMarks: pick("browserMark"), machineMarks: pick("machineMark") };
}

export interface OtherAccountsReach {
    /** Accounts other than the reporter's that were signed out on the device. */
    readonly accounts: number;
    readonly sessions: number;
}

/** End the other accounts' sessions that carry one of these marks, and only those. */
export async function signOutOtherAccounts(
    userId: string,
    marks: DeviceMarkSet
): Promise<OtherAccountsReach> {
    const where = [
        ...(marks.browserMarks.length ? [{ browserMark: { in: [...marks.browserMarks] } }] : []),
        ...(marks.machineMarks.length ? [{ machineMark: { in: [...marks.machineMarks] } }] : [])
    ];
    if (where.length === 0) return { accounts: 0, sessions: 0 };
    const states = await prisma.sessionState.findMany({
        where: { userId: { not: userId }, OR: where },
        select: { sessionId: true, userId: true },
        take: OTHER_SESSION_LIMIT
    });
    const byAccount = new Map<string, string[]>();
    for (const state of states) {
        if (state.userId === userId) continue;
        byAccount.set(state.userId, [...(byAccount.get(state.userId) ?? []), state.sessionId]);
    }
    let accounts = 0;
    let sessions = 0;
    for (const [other, ids] of byAccount) {
        const ended = await prisma.session.deleteMany({
            where: { userId: other, id: { in: ids } }
        });
        if (ended.count === 0) continue;
        accounts += 1;
        sessions += ended.count;
        // Written straight rather than through `recordAudit`, which would stamp
        // the entry with the reporter's own session and address.
        await prisma.auditLog
            .create({
                data: {
                    actorId: other,
                    action: "account.session.shared-device-lost",
                    metadata: JSON.stringify({ count: ended.count })
                }
            })
            .catch((caught: unknown) =>
                console.error("polaris: a shared-device audit entry could not be written:", caught)
            );
        await wordsFor(other, "notices")
            .then((t) =>
                notify({
                    userId: other,
                    event: "account.session.sharedDevice",
                    title: t("sharedDeviceLost.title"),
                    body: t("sharedDeviceLost.body", { count: ended.count }),
                    href: "/account/sessions",
                    vouch: true
                })
            )
            .catch((caught: unknown) =>
                console.error("polaris: a shared-device notice could not be sent:", caught)
            );
    }
    return { accounts, sessions };
}

/** A token issued for an organization's project, which Polaris does not know the origin of. */
export interface OrgTokenForReview {
    readonly id: string;
    readonly name: string;
    readonly prefix: string;
    readonly projectId: string;
    readonly projectName: string;
    readonly orgName: string;
}

/** Secrets in an organization's project that the reporter can reveal. */
export interface OrgSecretsForRotation {
    readonly projectId: string;
    readonly projectName: string;
    readonly orgName: string;
    readonly count: number;
}

export interface OrganizationsReach {
    /** Organizations whose owners and administrators were told. */
    readonly orgsNotified: number;
    readonly orgTokens: readonly OrgTokenForReview[];
    readonly orgSecrets: readonly OrgSecretsForRotation[];
}

/** The organizations the account belongs to or owns, newest membership first. */
async function organizationsOf(userId: string) {
    const [memberships, owned] = await Promise.all([
        prisma.organizationMember.findMany({
            where: { userId },
            select: { org: { select: { id: true, name: true, slug: true, ownerId: true } } },
            orderBy: { createdAt: "desc" },
            take: ORG_LIMIT
        }),
        prisma.organization.findMany({
            where: { ownerId: userId },
            select: { id: true, name: true, slug: true, ownerId: true },
            take: ORG_LIMIT
        })
    ]);
    const orgs = new Map<string, { id: string; name: string; slug: string; ownerId: string }>();
    for (const org of [...memberships.map((row) => row.org), ...owned]) orgs.set(org.id, org);
    return [...orgs.values()].slice(0, ORG_LIMIT);
}

/** Record the notice in one organization's history and return who is to be told:
 *  its owner and administrators, never the reporter. */
async function audienceOf(userId: string, org: { id: string; ownerId: string }): Promise<string[]> {
    const admins = await prisma.organizationMember.findMany({
        where: { orgId: org.id, role: { in: ORG_ADMIN_ROLES }, userId: { not: userId } },
        select: { userId: true },
        orderBy: { createdAt: "asc" },
        take: ORG_ADMIN_LIMIT
    });
    const told = new Set(admins.map((row) => row.userId));
    if (org.ownerId !== userId) told.add(org.ownerId);
    told.delete(userId);
    await recordAudit({
        actorId: userId,
        action: ORG_NOTICE_ACTION,
        orgId: org.id,
        metadata: { notified: told.size }
    });
    return [...told];
}

async function sendOrgNotices(
    audience: readonly string[],
    member: string,
    org: { name: string; slug: string }
): Promise<void> {
    await Promise.all(
        audience.map((admin) =>
            noticeGate
                .run(async () => {
                    const t = await wordsFor(admin, "notices");
                    await notify({
                        userId: admin,
                        event: "org.member.deviceLost",
                        title: t("memberDeviceLost.title", { org: org.name }),
                        body: t("memberDeviceLost.body", { member }),
                        href: `/account/organizations/${org.slug}/people`
                    });
                })
                .catch((caught: unknown) =>
                    console.error(
                        "polaris: an organization's lost-device notice could not be sent:",
                        caught
                    )
                )
        )
    );
}

/** The organizations among these the member already told about a lost device lately. */
async function toldLately(
    userId: string,
    orgIds: readonly string[],
    now: Date
): Promise<Set<string>> {
    const rows = await prisma.auditLog.findMany({
        where: {
            actorId: userId,
            action: ORG_NOTICE_ACTION,
            orgId: { in: [...orgIds] },
            at: { gte: new Date(now.getTime() - ORG_NOTICE_COOLDOWN_MS) }
        },
        select: { orgId: true },
        take: ORG_LIMIT
    });
    return new Set(rows.flatMap((row) => (row.orgId ? [row.orgId] : [])));
}

/**
 * List the reporter's organization tokens and secrets and, with `tell`, tell
 * each organization's owner and administrators. A press that ended nothing on
 * the device (it was already signed out, or the same press made again) tells
 * nobody a second time, and an organization told by this member within the
 * cooldown is not told again. The notices go out after the response.
 */
export async function reachOrganizations(
    userId: string,
    { tell = true, now = new Date() }: { tell?: boolean; now?: Date } = {}
): Promise<OrganizationsReach> {
    const orgs = await organizationsOf(userId);
    if (orgs.length === 0) return { orgsNotified: 0, orgTokens: [], orgSecrets: [] };
    const orgIds = orgs.map((org) => org.id);
    const orgName = new Map(orgs.map((org) => [org.id, org.name]));

    let orgsNotified = 0;
    if (tell) {
        const [reporter, lately] = await Promise.all([
            prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } }),
            toldLately(userId, orgIds, now)
        ]);
        const member = reporter?.name || reporter?.email || "";
        const audiences = await Promise.all(
            orgs
                .filter((org) => !lately.has(org.id))
                .map((org) =>
                    orgGate
                        .run(async () => ({ org, audience: await audienceOf(userId, org) }))
                        .catch((caught: unknown) => {
                            console.error(
                                "polaris: an organization could not be told about a lost device:",
                                caught
                            );
                            return { org, audience: [] as string[] };
                        })
                )
        );
        const told = audiences.filter((entry) => entry.audience.length > 0);
        orgsNotified = told.length;
        if (told.length > 0) {
            afterResponse(() =>
                Promise.all(
                    told.map(({ org, audience }) =>
                        orgGate.run(() => sendOrgNotices(audience, member, org))
                    )
                ).catch((caught: unknown) =>
                    console.error(
                        "polaris: a lost device's organization notices could not be sent:",
                        caught
                    )
                )
            );
        }
    }

    const [tokens, projects] = await Promise.all([
        // Polaris records no origin for a token made on a screen, so none is
        // revoked here: they are listed for the reporter to judge.
        prisma.apiKey.findMany({
            where: { userId, kind: "key", ciRuleId: null, revokedAt: null, project: { orgId: { in: orgIds } } },
            select: {
                id: true,
                name: true,
                prefix: true,
                project: { select: { id: true, name: true, orgId: true } }
            },
            orderBy: { createdAt: "desc" },
            take: LIST_LIMIT
        }),
        // A secret variable is revealed only to its project's owner (`revealEnvVar`).
        prisma.project.findMany({
            where: { ownerId: userId, orgId: { in: orgIds } },
            select: { id: true, name: true, orgId: true },
            take: LIST_LIMIT
        })
    ]);
    const orgTokens = tokens.flatMap((token) =>
        token.project?.orgId
            ? [
                  {
                      id: token.id,
                      name: token.name,
                      prefix: token.prefix,
                      projectId: token.project.id,
                      projectName: token.project.name,
                      orgName: orgName.get(token.project.orgId) ?? ""
                  }
              ]
            : []
    );
    return { orgsNotified, orgTokens, orgSecrets: await readableSecrets(projects, orgName) };
}

/** How many secret, readable variables each project holds, in its environments and services. */
async function readableSecrets(
    projects: readonly { id: string; name: string; orgId: string | null }[],
    orgName: ReadonlyMap<string, string>
): Promise<OrgSecretsForRotation[]> {
    if (projects.length === 0) return [];
    const environments = await prisma.environment.findMany({
        where: { projectId: { in: projects.map((project) => project.id) } },
        select: { id: true, projectId: true },
        take: 1000
    });
    const applications = environments.length
        ? await prisma.application.findMany({
              where: { environmentId: { in: environments.map((environment) => environment.id) } },
              select: { id: true, environmentId: true },
              take: 5000
          })
        : [];
    const projectOfEnvironment = new Map(
        environments.map((environment) => [environment.id, environment.projectId])
    );
    const projectOfScope = new Map<string, string>(projectOfEnvironment);
    for (const application of applications) {
        const project = projectOfEnvironment.get(application.environmentId);
        if (project) projectOfScope.set(application.id, project);
    }
    if (projectOfScope.size === 0) return [];
    const secrets = await prisma.envVar.findMany({
        where: {
            isSecret: true,
            sealed: false,
            OR: [
                {
                    scopeType: "environment",
                    scopeId: { in: environments.map((environment) => environment.id) }
                },
                ...(applications.length
                    ? [
                          {
                              scopeType: { in: ["application", "file"] },
                              scopeId: { in: applications.map((application) => application.id) }
                          }
                      ]
                    : [])
            ]
        },
        select: { scopeId: true },
        take: 10_000
    });
    const counts = new Map<string, number>();
    for (const secret of secrets) {
        const project = projectOfScope.get(secret.scopeId);
        if (project) counts.set(project, (counts.get(project) ?? 0) + 1);
    }
    return projects.flatMap((project) => {
        const count = counts.get(project.id) ?? 0;
        return count > 0 && project.orgId
            ? [
                  {
                      projectId: project.id,
                      projectName: project.name,
                      orgName: orgName.get(project.orgId) ?? "",
                      count
                  }
              ]
            : [];
    });
}

/** Share links the account has open, listed for review: Polaris does not record
 *  which device made one, and a link is never taken down on a guess. */
export async function openShareLinks(userId: string, now = new Date()): Promise<number> {
    return prisma.share.count({
        where: {
            ownerId: userId,
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
        }
    });
}
