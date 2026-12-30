/**
 * Turns a notify step's "When tapped, open" into the notice's link, as it is
 * sent. A destination that is gone, not the account's to see, or whose app is
 * no longer installed falls back to the automation.
 */

import type * as core from "@polaris/core";
import { isNoticePage } from "@/lib/notifications/notice-pages";

/** The stored link of a notice that opens nothing. */
export const NO_NOTICE_LINK = "";

export async function resolveNoticeHref(
    open: core.NoticeOpen | undefined,
    userId: string,
    automationHref: string
): Promise<string> {
    if (!open || open.kind === "automation") return automationHref;
    if (open.kind === "none") return NO_NOTICE_LINK;
    if (open.kind === "page") return isNoticePage(open.href) ? open.href : automationHref;
    try {
        const { findNoticeRecord } = await import("./notice-records");
        return (await findNoticeRecord(userId, open))?.href ?? automationHref;
    } catch (caught) {
        console.error("polaris: a notice destination could not be read:", caught);
        return automationHref;
    }
}
