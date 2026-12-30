/** The records installed apps offer as notice destinations, read as one account. */

import type { AppNoticeRecordPage, AppNoticeRecordQuery } from "@/lib/app-extensions/types";

/** One page of an app's records this account reaches; null when the app offers none. */
export async function noticeRecords(
    userId: string,
    app: string,
    ask: AppNoticeRecordQuery
): Promise<AppNoticeRecordPage | null> {
    const { actingUser } = await import("@/lib/mcp/acting-user");
    const user = await actingUser(userId);
    if (!user) return null;
    const { appNoticeRecords } = await import("@/lib/app-extensions/registry");
    return appNoticeRecords(app, user, ask);
}

export async function findNoticeRecord(
    userId: string,
    open: { app: string; type: AppNoticeRecordQuery["type"]; id: string }
) {
    const page = await noticeRecords(userId, open.app, {
        type: open.type,
        query: "",
        cursor: null,
        ids: [open.id]
    });
    const found = page?.items.find((item) => item.id === open.id);
    // Only a path of this dashboard is followed.
    return found && /^\/(?!\/)/.test(found.href) ? found : null;
}
