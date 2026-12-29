/**
 * A monitor's bells: down, up again, and a certificate about to expire. The
 * kinds are declared in the manifest (`notificationKinds`); each is told to
 * whoever runs status pages and whoever the page was shared with to edit, in
 * their own language, and never fails the run it reports on.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";
import type { DueCheck } from "./runner";
import { statusCatalogs } from "../../messages";
import { certDaysLeft, type CheckError } from "../model/checks";

export const MONITOR_DOWN = "status-pages.monitor-down";
export const MONITOR_UP = "status-pages.monitor-up";
export const CERT_EXPIRING = "status-pages.certificate-expiring";

/** How many people one monitor's news goes to at most. */
const AUDIENCE_LIMIT = 200;

async function audience(pageId: string): Promise<string[]> {
    const [managers, editors] = await Promise.all([
        host.accessHolders.usersWithPermission("status.manage"),
        host.accessGrants.grantHolders("status.page", pageId, "edit", AUDIENCE_LIMIT)
    ]);
    return [...new Set([...managers, ...editors])].slice(0, AUDIENCE_LIMIT);
}

async function words(userId: string) {
    let locale = "en-US";
    try {
        locale = await host.i18nLocaleService.getUserLocale(userId);
    } catch {
        // No stored choice: the built-in language.
    }
    return {
        locale,
        t: statusCatalogs.translator(locale as "en-US", "statusPages")
    };
}

/** What the monitor is called in a sentence: its service, and what it watches. */
function subject(row: DueCheck): string {
    const name = row.component?.name ?? "";
    return row.target ? `${name} (${row.target})` : name;
}

async function send(
    row: DueCheck,
    event: string,
    level: "danger" | "success" | "warning",
    dedupKey: string,
    text: (t: Awaited<ReturnType<typeof words>>) => { title: string; body: string }
): Promise<void> {
    const pageId = row.component?.pageId;
    if (!pageId) return;
    try {
        const people = await audience(pageId);
        await Promise.allSettled(
            people.map(async (userId) => {
                const said = text(await words(userId));
                return host.notificationsDispatch.notify({
                    userId,
                    event,
                    level,
                    ...said,
                    href: `/status-pages/${pageId}/monitors/${row.id}`,
                    metadata: { checkId: row.id },
                    dedupKey
                });
            })
        );
    } catch (error) {
        console.error(`[status-pages] the alert ${event} could not be raised:`, error);
    }
}

export async function tellMonitor(
    row: DueCheck,
    change: "down" | "up",
    error: CheckError | null
): Promise<void> {
    const down = change === "down";
    await send(
        row,
        down ? MONITOR_DOWN : MONITOR_UP,
        down ? "danger" : "success",
        `${down ? MONITOR_DOWN : MONITOR_UP}:${row.id}:${Date.now()}`,
        ({ t }) => ({
            title: t(down ? "notify.downTitle" : "notify.upTitle", { name: subject(row) }),
            body: down
                ? t("notify.downBody", {
                      page: row.component?.page.title ?? "",
                      reason: t(`checkError.${error ?? "network"}`)
                  })
                : t("notify.upBody", { page: row.component?.page.title ?? "" })
        })
    );
}

export async function tellCertExpiring(row: DueCheck, expiresAt: Date, now: Date): Promise<void> {
    await send(
        row,
        CERT_EXPIRING,
        "warning",
        `${CERT_EXPIRING}:${row.id}:${expiresAt.toISOString()}`,
        ({ t, locale }) => ({
            title: t("notify.certTitle", { name: subject(row) }),
            body: t("notify.certBody", {
                days: Math.max(0, certDaysLeft(expiresAt, now)).toString(),
                date: expiresAt.toLocaleDateString(locale, { dateStyle: "medium" })
            })
        })
    );
}
