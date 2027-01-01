/**
 * The other repositories of a session: cloned beside its own checkout, each in
 * a folder of its own, and shown in its files and changes under a mark no path
 * of the checkout uses. Pure: names and paths only.
 */

export interface ExtraRepo {
    /** "owner/name" on GitHub. */
    readonly repo: string;
    /** Its folder, beside the session's checkout. */
    readonly dir: string;
}

/** The most repositories one session takes besides its own. */
export const EXTRA_REPOS_MAX = 4;

/** What a path of another repository starts with: "@@folder/path". */
export const EXTRA_MARK = "@@";

const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;

/** A folder for each repository, none of them the checkout's own. */
export function extraReposFor(primary: string, others: readonly string[]): ExtraRepo[] {
    const taken = new Set(["repo", "workspace", (primary.split("/")[1] ?? "").toLowerCase()]);
    const found: ExtraRepo[] = [];
    for (const repo of others) {
        const [owner = "", name = ""] = repo.split("/");
        if (!NAME.test(owner) || !NAME.test(name) || repo.toLowerCase() === primary.toLowerCase())
            continue;
        if (found.some((each) => each.repo.toLowerCase() === repo.toLowerCase())) continue;
        let dir = taken.has(name.toLowerCase()) ? `${owner}-${name}` : name;
        for (let next = 2; taken.has(dir.toLowerCase()); next += 1)
            dir = `${owner}-${name}-${next}`;
        taken.add(dir.toLowerCase());
        found.push({ repo, dir });
    }
    return found.slice(0, EXTRA_REPOS_MAX);
}

/** What the session's row holds, read back with nothing trusted. */
export function storedExtraRepos(value: unknown): ExtraRepo[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((each: unknown) => {
        const { repo, dir } = (each ?? {}) as { repo?: unknown; dir?: unknown };
        if (typeof repo !== "string" || typeof dir !== "string" || !NAME.test(dir)) return [];
        const parts = repo.split("/");
        if (parts.length !== 2 || !parts.every((part) => NAME.test(part))) return [];
        return [{ repo, dir }];
    });
}

/** The repository a marked path is in, and the path inside it; null for a path
 *  of the checkout itself or a folder the session does not have. */
export function splitExtraPath(
    path: string,
    extras: readonly ExtraRepo[]
): { dir: string; path: string } | null {
    if (!path.startsWith(EXTRA_MARK)) return null;
    const slash = path.indexOf("/");
    if (slash < 0) return null;
    const dir = path.slice(EXTRA_MARK.length, slash);
    if (!extras.some((each) => each.dir === dir)) return null;
    return { dir, path: path.slice(slash + 1) };
}

export const extraPath = (dir: string, path: string): string => `${EXTRA_MARK}${dir}/${path}`;

/** The folder beside a checkout. */
export const siblingDir = (workdir: string, dir: string): string =>
    workdir.replace(/[^/]*\/*$/, "") + dir;

/** A path as a person reads it: the repository's folder, without the mark. */
export const shownPath = (path: string): string =>
    path.startsWith(EXTRA_MARK) ? path.slice(EXTRA_MARK.length) : path;

/**
 * Clone each one the machine does not have yet. `$POLARIS_EXTRA_REPOS` is
 * base64 of "folder<TAB>owner/name<TAB>header" lines; the header is the
 * person's own sign-in and never stays in the clone's config.
 */
export const CLONE_EXTRA_REPOS: readonly string[] = [
    'if [ -n "$POLARIS_EXTRA_REPOS" ]; then',
    "  printf %s \"$POLARIS_EXTRA_REPOS\" | base64 -d | while IFS=\"$(printf '\\t')\" read -r polaris_dir polaris_name polaris_header || [ -n \"$polaris_dir\" ]; do",
    '    polaris_dest="$(dirname "$POLARIS_WORKDIR")/$polaris_dir"',
    '    [ -e "$polaris_dest" ] && continue',
    '    echo "polaris: fetching $polaris_name"',
    '    if git clone --depth 50 -c http.extraHeader="$polaris_header" "https://github.com/$polaris_name.git" "$polaris_dest" </dev/null; then',
    '      git -C "$polaris_dest" config --unset-all http.extraHeader || true',
    '      git -C "$polaris_dest" checkout -q -b "$POLARIS_BRANCH" || true',
    '      if [ "$POLARIS_AS_ROOT" = "yes" ]; then chown -R "$POLARIS_RUNAS" "$polaris_dest" 2>/dev/null || true; fi',
    "    else",
    '      echo "polaris: $polaris_name could not be cloned"',
    '      rm -rf "$polaris_dest"',
    "    fi",
    "  done",
    "fi",
    "unset POLARIS_EXTRA_REPOS"
];

/** The lines `CLONE_EXTRA_REPOS` reads, before they are base64. */
export const extraCloneLines = (
    repos: readonly (ExtraRepo & { readonly header: string })[]
): string => repos.map((each) => `${each.dir}\t${each.repo}\t${each.header}\n`).join("");
