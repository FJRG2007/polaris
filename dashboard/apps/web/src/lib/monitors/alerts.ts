/**
 * A monitor's bells: down, up again, and a certificate about to expire. Each is
 * told, in the reader's own language, to whoever runs monitors or status pages,
 * to whoever may edit a page showing it, and to whoever made it. Down is an open
 * condition, closed when the monitor recovers. A failure to send never fails the
 * run it reports on.
 *
 * Server-only.
 */

import type { DueCheck } from "./runner";
import { grantHolders } from "@/lib/access/grants";
import { notify } from "@/lib/notifications/dispatch";
import { certDaysLeft, type CheckError } from "./checks";
import { getUserLocale } from "@/lib/i18n/locale-service";
import { usersWithPermission } from "@/lib/access/holders";
import { wordsFor } from "@/lib/notifications/notice-words";
import { resolveCondition } from "@/lib/notification-service";

/** How many people one monitor's news goes to at most. */
const AUDIENCE_LIMIT = 200;

export const monitorCondition = (id: string) => `monitor:${id}`;

async function audience(row: DueCheck): Promise<string[]> {
    const pageIds = [...new Set((row.links ?? []).map((link) => link.component.pageId))];
    const groups = await Promise.all([
        usersWithPermission("status.manage"),
        // One on no status page is Watch's alone.
        pageIds.length ? Promise.resolve([]) : usersWithPermission("deploy.manage"),
        ...pageIds.map((pageId) => grantHolders("status.page", pageId, "edit", AUDIENCE_LIMIT))
    ]);
    const creator = row.createdById ? [row.createdById] : [];
    return [...new Set([...creator, ...groups.flat()])].slice(0, AUDIENCE_LIMIT);
}

/** What the monitor is called in a sentence. */
function subject(row: DueCheck): string {
    if (row.name && row.target) return `${row.name} (${row.target})`;
    return row.name || row.target;
}

type Words = Awaited<ReturnType<typeof wordsFor<"watch">>>;

async function send(
    row: DueCheck,
    notice: {
        event: string;
        level: "danger" | "success" | "warning";
        condition?: string;
        dedupKey?: string;
    },
    text: (t: Words, userId: string) => Promise<{ title: string; body: string }>
): Promise<void> {
    try {
        const people = await audience(row);
        await Promise.allSettled(
            people.map(async (userId) =>
                notify({
                    userId,
                    ...notice,
                    ...(await text(await wordsFor(userId, "watch"), userId)),
                    actionRequired: notice.level === "danger",
                    href: `/watch/monitors/${row.id}`,
                    metadata: { monitorId: row.id }
                })
            )
        );
    } catch (error) {
        console.error(`[monitors] the alert ${notice.event} could not be raised:`, error);
    }
}

export async function tellMonitor(
    row: DueCheck,
    change: "down" | "up",
    error: CheckError | null
): Promise<void> {
    const name = subject(row);
    if (change === "down") {
        await send(
            row,
            {
                event: "watch.monitorDown",
                level: "danger",
                condition: monitorCondition(row.id)
            },
            async (t) => ({
                title: t("monitors.notify.downTitle", { name }),
                body: t(`monitors.checkError.${error ?? "network"}`)
            })
        );
        return;
    }
    await resolveCondition(monitorCondition(row.id));
    await send(
        row,
        {
            event: "watch.monitorUp",
            level: "success",
            dedupKey: `watch.monitorUp:${row.id}:${Date.now()}`
        },
        async (t) => ({
            title: t("monitors.notify.upTitle", { name }),
            body: t("monitors.notify.upBody")
        })
    );
}

export async function tellCertExpiring(row: DueCheck, expiresAt: Date, now: Date): Promise<void> {
    await send(
        row,
        {
            event: "watch.certExpiring",
            level: "warning",
            dedupKey: `watch.certExpiring:${row.id}:${expiresAt.toISOString()}`
        },
        async (t, userId) => ({
            title: t("monitors.notify.certTitle", { name: subject(row) }),
            body: t("monitors.notify.certBody", {
                days: Math.max(0, certDaysLeft(expiresAt, now)).toString(),
                date: expiresAt.toLocaleDateString(await getUserLocale(userId), {
                    dateStyle: "medium"
                })
            })
        })
    );
}
