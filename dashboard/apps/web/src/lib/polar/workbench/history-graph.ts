/**
 * The history of a checkout as rows with graph lines: which lane each commit
 * sits in, and which lines cross its row. Pure.
 */

export interface Commit {
    readonly hash: string;
    readonly parents: readonly string[];
    readonly author: string;
    /** Seconds since 1970. */
    readonly at: number;
    /** The branches and tags pointing at it. */
    readonly refs: readonly string[];
    readonly subject: string;
}

export interface GraphRow {
    readonly lane: number;
    /** Lanes that cross the row without touching its commit. */
    readonly through: readonly number[];
    /** Lanes coming down into the commit. */
    readonly into: readonly number[];
    /** Lanes leaving the commit towards its parents. */
    readonly out: readonly number[];
}

/** `git log` lines, fields parted by U+001F. */
export function parseHistory(text: string): Commit[] {
    const commits: Commit[] = [];
    for (const line of text.split("\n")) {
        const [hash, parents, author, at, refs, ...subject] = line.split("\u001f");
        // A line cut short by the size limit has fewer fields: left out.
        if (!hash || subject.length === 0) continue;
        commits.push({
            hash,
            parents: parents ? parents.split(" ") : [],
            author: author ?? "",
            at: Number(at) || 0,
            refs: refs
                ? refs
                      .split(", ")
                      .map((ref) => ref.replace(/^HEAD -> /, ""))
                      .filter((ref) => ref !== "HEAD" && ref !== "origin/HEAD")
                : [],
            subject: subject.join(" ").trimEnd()
        });
    }
    return commits;
}

/** Newest first, as git lists them with `--date-order`. */
export function graphRows(commits: readonly Commit[]): GraphRow[] {
    /** The commit each lane is waiting for. */
    const lanes: (string | null)[] = [];
    const free = () => {
        const at = lanes.indexOf(null);
        return at === -1 ? lanes.push(null) - 1 : at;
    };
    return commits.map(({ hash, parents }) => {
        const into = lanes.flatMap((waiting, index) => (waiting === hash ? [index] : []));
        const lane = into[0] ?? free();
        const through = lanes.flatMap((waiting, index) =>
            waiting !== null && waiting !== hash ? [index] : []
        );
        for (const index of into) lanes[index] = null;
        lanes[lane] = null;
        const out = parents.map((parent, index) => {
            const known = lanes.indexOf(parent);
            if (known !== -1) return known;
            const to = index === 0 ? lane : free();
            lanes[to] = parent;
            return to;
        });
        return { lane, through, into, out };
    });
}
