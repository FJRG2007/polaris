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
    /** A branch its clone starts from: a fork's parent's. Default branch otherwise. */
    readonly base?: string;
}

/** The most repositories one session takes besides its own. */
export const EXTRA_REPOS_MAX = 4;

/** What a path of another repository starts with: "@@folder/path". */
export const EXTRA_MARK = "@@";

const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const BRANCH = /^[A-Za-z0-9_](?!.*\.\.)[A-Za-z0-9_./-]{0,200}$/;

/** A folder for each repository, none of them the checkout's own. */
export function extraReposFor(primary: string, others: readonly string[]): ExtraRepo[] {
    const taken = new Set(["repo", "workspace", (primary.split("/")[1] ?? "").toLowerCase()]);
    const found: ExtraRepo[] = [];
    for (const repo of others) {
        const [owner = "", name = "", more] = repo.split("/");
        if (more !== undefined) continue;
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
        const { repo, dir, base } = (each ?? {}) as Record<string, unknown>;
        if (typeof repo !== "string" || typeof dir !== "string" || !NAME.test(dir)) return [];
        const parts = repo.split("/");
        if (parts.length !== 2 || !parts.every((part) => NAME.test(part))) return [];
        return [
            { repo, dir, ...(typeof base === "string" && BRANCH.test(base) ? { base } : {}) }
        ];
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

/** Why another repository is not in the session, as the boot writes it down. */
export const EXTRA_PROBLEMS = ["signIn", "denied", "space", "network", "failed"] as const;
export type ExtraProblem = (typeof EXTRA_PROBLEMS)[number];

/** Which file beside the checkout says why one is missing. */
export const problemFile = (dir: string): string => `.polaris-extra-${dir}`;

/**
 * Clone each one the machine does not have yet. `$POLARIS_EXTRA_REPOS` is
 * base64 of "folder<TAB>owner/name<TAB>header<TAB>branch" lines, "-" for no
 * header or branch (a tab is white space to `read`, so no field may be empty).
 * The header is the person's own sign-in and never stays in the clone's config.
 * One that cannot be cloned leaves the reason beside the checkout.
 */
export const CLONE_EXTRA_REPOS: readonly string[] = [
    'if [ -n "$POLARIS_EXTRA_REPOS" ]; then',
    "  printf %s \"$POLARIS_EXTRA_REPOS\" | base64 -d | while IFS=\"$(printf '\\t')\" read -r polaris_dir polaris_name polaris_header polaris_from || [ -n \"$polaris_dir\" ]; do",
    '    polaris_dest="$(dirname "$POLARIS_WORKDIR")/$polaris_dir"',
    '    polaris_why="$(dirname "$POLARIS_WORKDIR")/.polaris-extra-$polaris_dir"',
    '    rm -f "$polaris_why"',
    '    [ -e "$polaris_dest" ] && continue',
    '    if [ "$polaris_header" = "-" ]; then echo signIn > "$polaris_why"; continue; fi',
    '    echo "polaris: fetching $polaris_name"',
    '    if polaris_out="$(git clone --depth 50 -c http.extraHeader="$polaris_header" "https://github.com/$polaris_name.git" "$polaris_dest" </dev/null 2>&1)"; then',
    // A fork takes up its parent's branch there, when that ever reached GitHub.
    "      polaris_start=HEAD",
    '      if [ "$polaris_from" != "-" ] && git -C "$polaris_dest" fetch -q --depth 50 origin "$polaris_from" </dev/null 2>/dev/null; then polaris_start=FETCH_HEAD; fi',
    '      git -C "$polaris_dest" config --unset-all http.extraHeader || true',
    '      git -C "$polaris_dest" checkout -q -b "$POLARIS_BRANCH" "$polaris_start" || true',
    '      if [ "$POLARIS_AS_ROOT" = "yes" ]; then chown -R "$POLARIS_RUNAS" "$polaris_dest" 2>/dev/null || true; fi',
    "    else",
    '      echo "polaris: $polaris_name could not be cloned"',
    "      printf '%s\\n' \"$polaris_out\" | tail -n 3",
    "      case $polaris_out in",
    "        *'403'*|*'not found'*|*'Authentication failed'*|*'could not read Username'*) polaris_said=denied;;",
    "        *'No space left'*) polaris_said=space;;",
    "        *'Could not resolve'*|*'unable to access'*|*'Connection'*) polaris_said=network;;",
    "        *) polaris_said=failed;;",
    "      esac",
    '      echo "$polaris_said" > "$polaris_why"',
    '      rm -rf "$polaris_dest"',
    "    fi",
    "  done",
    "fi",
    "unset POLARIS_EXTRA_REPOS"
];

/**
 * After the checkout's own git is set up: each other repository asks the same
 * helper, and git says which repository it asks for, so the helper's answer is
 * held to the ones the session was started with (`askedRepository`).
 * `$POLARIS_EXTRA_DIRS` is their folders, plain names only.
 */
export const CONFIGURE_EXTRA_REPOS: readonly string[] = [
    'if [ -n "$POLARIS_EXTRA_DIRS" ] && [ -f "$POLARIS_STATE_DIR/git-credential.sh" ]; then',
    "  git config credential.https://github.com.useHttpPath true",
    '  polaris_user="$(git config --local user.name || true)"',
    '  polaris_mail="$(git config --local user.email || true)"',
    "  for polaris_dir in $POLARIS_EXTRA_DIRS; do",
    '    polaris_dest="$(dirname "$POLARIS_WORKDIR")/$polaris_dir"',
    '    if [ ! -d "$polaris_dest/.git" ] || [ -L "$polaris_dest" ]; then continue; fi',
    '    polaris_config="$polaris_dest/.git/config"',
    '    git config --file "$polaris_config" credential.https://github.com.helper "!sh \\"$POLARIS_STATE_DIR/git-credential.sh\\"" || true',
    '    git config --file "$polaris_config" credential.https://github.com.username x-access-token || true',
    '    git config --file "$polaris_config" credential.https://github.com.useHttpPath true || true',
    '    if [ -n "$polaris_user" ] && [ -n "$polaris_mail" ]; then',
    '      git config --file "$polaris_config" user.name "$polaris_user" || true',
    '      git config --file "$polaris_config" user.email "$polaris_mail" || true',
    "    fi",
    '    if [ "$POLARIS_AS_ROOT" = "yes" ]; then chown "$POLARIS_RUNAS" "$polaris_config" 2>/dev/null || true; fi',
    "  done",
    "fi",
    "unset POLARIS_EXTRA_DIRS"
];

/** The lines `CLONE_EXTRA_REPOS` reads, before they are base64. A header of
 *  null is a repository whose person has no sign-in for it now. */
export const extraCloneLines = (
    repos: readonly (ExtraRepo & { readonly header: string | null })[]
): string =>
    repos
        .map((each) => `${each.dir}\t${each.repo}\t${each.header ?? "-"}\t${each.base ?? "-"}\n`)
        .join("");

/**
 * Whose repository git is asking a sign-in for, in a session with more than
 * one: its own, another it was started with, or one it has no business with.
 * `asked` is the path git gave the helper, untrusted. A session with no other
 * repository, and a helper that names none, are the checkout's own as before.
 */
export function askedRepository(
    asked: string | null,
    primary: string,
    extras: readonly ExtraRepo[]
): { kind: "primary" } | { kind: "extra"; repo: string } | { kind: "other" } {
    const name = (asked ?? "").trim().replace(/\/+$/, "").replace(/\.git$/i, "").toLowerCase();
    if (!name || !extras.length || name === primary.toLowerCase()) return { kind: "primary" };
    const extra = extras.find((each) => each.repo.toLowerCase() === name);
    return extra ? { kind: "extra", repo: extra.repo } : { kind: "other" };
}
