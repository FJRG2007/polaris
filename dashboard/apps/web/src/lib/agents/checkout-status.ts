/**
 * git's own status of a session's checkout, read from `git status
 * --porcelain=v2 -z`: what is staged, what is changed, what is new, what is in
 * conflict, and how far the branch is from the one it follows. Pure.
 */

export const CHANGE_CODES = ["modified", "added", "deleted", "renamed", "copied", "type"] as const;
export type ChangeCode = (typeof CHANGE_CODES)[number];

export interface StatusEntry {
    readonly path: string;
    readonly code: ChangeCode;
    /** Where a renamed or copied file was. */
    readonly from?: string;
}

/** Which sides changed a file in conflict, as git names them. */
export type ConflictCode =
    | "bothModified"
    | "bothAdded"
    | "bothDeleted"
    | "deletedByUs"
    | "deletedByThem"
    | "addedByUs"
    | "addedByThem";

export interface CheckoutStatus {
    /** Null on a commit with no branch. */
    readonly branch: string | null;
    readonly upstream: string | null;
    readonly ahead: number;
    readonly behind: number;
    readonly hasRemote: boolean;
    /** What git is halfway through. */
    readonly doing: "merge" | "rebase" | "pick" | null;
    readonly staged: readonly StatusEntry[];
    readonly changed: readonly StatusEntry[];
    readonly untracked: readonly string[];
    readonly conflicts: readonly { readonly path: string; readonly code: ConflictCode }[];
    /** The list was longer than could be read at once. */
    readonly truncated: boolean;
    /** The branch the work started from has commits this one does not. */
    readonly base?: { readonly name: string; readonly behind: number };
    /** Only recent history was downloaded. */
    readonly shallow?: boolean;
    /** Submodules not downloaded. */
    readonly submodules?: number;
}

const CODES: Record<string, ChangeCode> = {
    M: "modified",
    A: "added",
    D: "deleted",
    R: "renamed",
    C: "copied",
    T: "type"
};

const CONFLICTS: Record<string, ConflictCode> = {
    UU: "bothModified",
    AA: "bothAdded",
    DD: "bothDeleted",
    DU: "deletedByUs",
    UD: "deletedByThem",
    AU: "addedByUs",
    UA: "addedByThem"
};

/** Everything after the first `count` spaces: a path may hold spaces itself. */
function afterFields(record: string, count: number): string {
    let at = -1;
    for (let field = 0; field < count; field++) {
        at = record.indexOf(" ", at + 1);
        if (at === -1) return "";
    }
    return record.slice(at + 1);
}

export function parseStatus(
    output: string,
    about: {
        doing: string;
        hasRemote: boolean;
        total: number;
        lag?: number;
        shallow?: boolean;
        submodules?: number;
        base?: string;
    }
): CheckoutStatus {
    // Whatever follows the last separator is a record cut short.
    const records = output.split("\0").slice(0, -1);
    const staged: StatusEntry[] = [];
    const changed: StatusEntry[] = [];
    const untracked: string[] = [];
    const conflicts: { path: string; code: ConflictCode }[] = [];
    let branch: string | null = null;
    let upstream: string | null = null;
    let ahead = 0;
    let behind = 0;
    for (let index = 0; index < records.length; index++) {
        const record = records[index]!;
        if (record.startsWith("# branch.head ")) {
            const name = record.slice(14);
            branch = name === "(detached)" ? null : name;
        } else if (record.startsWith("# branch.upstream ")) upstream = record.slice(18);
        else if (record.startsWith("# branch.ab ")) {
            const found = /\+(\d+) -(\d+)/.exec(record);
            ahead = Number(found?.[1] ?? 0);
            behind = Number(found?.[2] ?? 0);
        } else if (record.startsWith("? ")) untracked.push(record.slice(2));
        else if (record.startsWith("u ")) {
            const path = afterFields(record, 10);
            if (path)
                conflicts.push({ path, code: CONFLICTS[record.slice(2, 4)] ?? "bothModified" });
        } else if (record.startsWith("1 ") || record.startsWith("2 ")) {
            const moved = record.startsWith("2 ");
            const path = afterFields(record, moved ? 9 : 8);
            const from = moved ? records[++index] : undefined;
            if (!path) continue;
            const add = (list: StatusEntry[], letter: string) => {
                const code = CODES[letter];
                if (code)
                    list.push(
                        from && (code === "renamed" || code === "copied")
                            ? { path, code, from }
                            : { path, code }
                    );
            };
            add(staged, record[2]!);
            add(changed, record[3]!);
        }
    }
    return {
        branch,
        upstream,
        ahead,
        behind,
        hasRemote: about.hasRemote,
        doing:
            about.doing === "merge" || about.doing === "rebase" || about.doing === "pick"
                ? about.doing
                : null,
        staged,
        changed,
        untracked,
        conflicts,
        truncated: records.length < about.total,
        ...(about.base && about.lag ? { base: { name: about.base, behind: about.lag } } : {}),
        ...(about.shallow ? { shallow: true } : {}),
        ...(about.submodules ? { submodules: about.submodules } : {})
    };
}
