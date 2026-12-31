/** How git's status of a checkout is drawn: the letter and color each file and
 *  folder carries. Pure. */

import type { ChangeCode, CheckoutStatus } from "@/lib/agents/checkout-status";

export type MarkTone = "changed" | "added" | "deleted" | "conflict";
export interface FileMark {
    readonly letter: string;
    readonly tone: MarkTone;
}

const MARKS: Record<ChangeCode, FileMark> = {
    modified: { letter: "M", tone: "changed" },
    type: { letter: "T", tone: "changed" },
    added: { letter: "A", tone: "added" },
    copied: { letter: "C", tone: "added" },
    renamed: { letter: "R", tone: "added" },
    deleted: { letter: "D", tone: "deleted" }
};
export const NEW_MARK: FileMark = { letter: "U", tone: "added" };
export const CONFLICT_MARK: FileMark = { letter: "!", tone: "conflict" };

export const TONE_TEXT: Record<MarkTone, string> = {
    changed: "text-warning-ink",
    added: "text-success-ink",
    deleted: "text-danger-ink",
    conflict: "text-danger-ink"
};

export const markOf = (code: ChangeCode): FileMark => MARKS[code];

/** Every file git has something to say about, and the folders around them. */
export function marksOf(status: CheckoutStatus | null): {
    files: ReadonlyMap<string, FileMark>;
    folders: ReadonlyMap<string, MarkTone>;
} {
    const files = new Map<string, FileMark>();
    const folders = new Map<string, MarkTone>();
    if (!status) return { files, folders };
    const RANK: Record<MarkTone, number> = { added: 0, deleted: 1, changed: 2, conflict: 3 };
    const mark = (path: string, what: FileMark) => {
        files.set(path, what);
        // A folder whose files are gone is not marked by them: it may be gone too.
        for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
            const folder = path.slice(0, at);
            const now = folders.get(folder);
            if (!now || RANK[now] < RANK[what.tone]) folders.set(folder, what.tone);
        }
    };
    for (const { path, code } of status.staged) mark(path, MARKS[code]);
    for (const path of status.untracked) mark(path, NEW_MARK);
    for (const { path, code } of status.changed) mark(path, MARKS[code]);
    for (const { path } of status.conflicts) mark(path, CONFLICT_MARK);
    return { files, folders };
}

/** The checkout's files once something was done to them, drawn before the
 *  session's machine is asked again. */
export function withMoved(paths: readonly string[], from: string, to: string | null): string[] {
    return paths.flatMap((path) =>
        path !== from && !path.startsWith(`${from}/`)
            ? [path]
            : to === null
              ? []
              : [to + path.slice(from.length)]
    );
}

/** A free name for a copy, beside the original: "file copy.ts", "file copy 2.ts". */
export function copyName(path: string, word: string, taken: (path: string) => boolean): string {
    const folder = path.slice(0, path.lastIndexOf("/") + 1);
    const name = path.slice(folder.length);
    // A name that is all extension (".env") has none.
    const dot = name.lastIndexOf(".") > 0 ? name.lastIndexOf(".") : name.length;
    for (let count = 1; ; count++) {
        const next = `${folder}${name.slice(0, dot)} ${word}${count > 1 ? ` ${count}` : ""}${name.slice(dot)}`;
        if (!taken(next)) return next;
    }
}
