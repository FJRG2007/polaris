/**
 * Follows the encryption lines of one open conversation, so a screen that drew
 * "sealed" (or "not") from an answer read earlier is told the moment the line
 * saying it changed arrives on the stream, not at the next reload.
 *
 * The first window seen only sets the baseline: a conversation opened already
 * sealed is not a change. After that, the newest encryption line differing from
 * the one before is.
 */

import { sealingNoticeOf, type SealingNotice } from "@/lib/chat/notice-text";

type Row = { readonly kind: string; readonly body: string };

/** The state the newest encryption line in `rows` announces, or null when it holds none. */
export function newestSealingNotice(rows: readonly Row[]): SealingNotice | null {
    for (let index = rows.length - 1; index >= 0; index--) {
        const row = rows[index];
        if (row?.kind !== "system") continue;
        const notice = sealingNoticeOf(row.body);
        if (notice !== null) return notice;
    }
    return null;
}

export type SealingNoticeWatch = { observe(rows: readonly Row[]): boolean };

/** `observe` answers true when `rows` newly show an encryption line that differs from the last one seen. */
export function watchSealingNotices(): SealingNoticeWatch {
    let started = false;
    let last: SealingNotice | null = null;
    return {
        observe(rows) {
            const now = newestSealingNotice(rows);
            if (!started) {
                started = true;
                last = now;
                return false;
            }
            if (now === null || now === last) return false;
            last = now;
            return true;
        }
    };
}
