/**
 * Keeping what a discard is about to throw away, so it can be put back. A file
 * is read first: its text is written back, a deletion is done again. A file
 * that cannot be read as text cannot be kept, and then nothing is promised.
 */

import * as polls from "@/components/agents/sessions/sessions-polls";
import * as checkout from "@/components/agents/sessions/checkout-client";

/** Files read one by one: past this the discard is asked about instead. */
export const UNDO_MOST = 20;

export async function keepFiles(
    sessionId: string,
    paths: readonly string[]
): Promise<(() => Promise<boolean>) | null> {
    if (paths.length > UNDO_MOST) return null;
    const kept: { path: string; text: string | null }[] = [];
    for (const path of paths) {
        const file = (await polls.sessionFile({ sessionId, path }).catch(() => null))?.answer;
        if (file?.kind === "missing") kept.push({ path, text: null });
        else if (file?.kind === "text" && file.version !== undefined) kept.push({ path, text: file.text });
        else return null;
    }
    return async () => {
        let all = true;
        for (const { path, text } of kept) {
            const done =
                text === null
                    ? await checkout.deletePaths(sessionId, [path]).catch(() => null)
                    : await checkout
                          .writeFile(sessionId, { path, text, version: "-", force: true })
                          .catch(() => null);
            all = Boolean(done?.ok) && all;
        }
        return all;
    };
}
