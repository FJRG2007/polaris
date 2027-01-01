/**
 * The shell that packs a checkout's work that never reached a remote, and puts
 * it into another checkout of the same repository: commits no remote has, the
 * staged and unstaged changes, and the new files git does not ignore.
 *
 * Pure, so both scripts run with sh against temporary repositories in a test.
 */

import { shellQuote } from "./session-hooks";

/** Paths an older build of Polaris wrote into a checkout, some holding the
 *  session's token. See `saveWorkScript`. */
export const POLARIS_FILES = [
    ".mcp.json",
    ".claude/settings.local.json",
    ".claude/polaris-hook.sh"
] as const;

/** The most unpushed work one pack carries. */
export const CARRY_LIMIT_BYTES = 50 * 1024 * 1024;

const MARK = "@carry";

/** What a script answered: its word and what came after it. */
export function carrySaid(output: string): { word: string; rest: string } | null {
    const line = output
        .split("\n")
        .map((entry) => entry.trim())
        .filter((entry) => entry.startsWith(`${MARK} `))
        .at(-1);
    if (!line) return null;
    const [, word = "", ...rest] = line.split(" ");
    return { word, rest: rest.join(" ") };
}

/** Into the checkout, with git trusting it whoever runs the script. */
const enter = (workdir: string): string[] => [
    `say() { echo "${MARK} $*"; }`,
    // Double quoted: a server's working directory may start with $HOME.
    `cd "${workdir}" 2>/dev/null || { say nocheckout; exit 0; }`,
    'g() { git -c safe.directory="$PWD" -c core.quotePath=false "$@"; }',
    "g rev-parse -q --verify HEAD >/dev/null 2>&1 || { say nocheckout; exit 0; }"
];

/**
 * Pack the work into `out`. Answers `none`, `packed <bytes>`, `toolarge`,
 * `nocheckout` or `failed`. A file Polaris wrote that holds a token never goes
 * in (`POLARIS_FILES`).
 */
export function packScript(workdir: string, out: string, limit = CARRY_LIMIT_BYTES): string {
    return [
        ...enter(workdir),
        'd=$(mktemp -d "${TMPDIR:-/tmp}/polaris-carry.XXXXXX") || { say failed; exit 0; }',
        "trap 'rm -rf \"$d\"' EXIT",
        "set --",
        ...POLARIS_FILES.map(
            (file) =>
                `if grep -q -e 'Bearer ' -e 'polaris-hook.sh' -e 'Written by Polaris' ${shellQuote(file)} 2>/dev/null; then set -- "$@" ${shellQuote(`:(top,exclude,literal)${file}`)}; fi`
        ),
        'g rev-parse HEAD > "$d/head"',
        // The commits the other checkout has to have before the bundle applies.
        'g rev-list --boundary HEAD --not --remotes 2>/dev/null | sed -n "s/^-//p" > "$d/needs"',
        'if [ -n "$(g rev-list -n 1 HEAD --not --remotes 2>/dev/null)" ]; then',
        '  g bundle create "$d/commits.bundle" HEAD --not --remotes >/dev/null 2>&1 || { say failed; exit 0; }',
        "fi",
        'g diff --cached --binary --no-ext-diff --no-textconv -- . "$@" > "$d/staged.patch" || { say failed; exit 0; }',
        'g diff --binary --no-ext-diff --no-textconv -- . "$@" > "$d/unstaged.patch" || { say failed; exit 0; }',
        'g ls-files -z --others --exclude-standard -- . "$@" > "$d/untracked" || { say failed; exit 0; }',
        'if [ ! -f "$d/commits.bundle" ] && [ ! -s "$d/staged.patch" ] && [ ! -s "$d/unstaged.patch" ] && [ ! -s "$d/untracked" ]; then',
        "  say none; exit 0",
        "fi",
        // Measured before anything is archived, so a huge folder never fills the disk.
        'new=0; [ -s "$d/untracked" ] && new=$(xargs -0 stat -c %s -- < "$d/untracked" 2>/dev/null | awk \'{ total += $1 } END { printf "%.0f", total }\')',
        `[ "\${new:-0}" -le ${limit} ] || { say toolarge; exit 0; }`,
        'if [ -s "$d/untracked" ]; then',
        '  tar -cf "$d/untracked.tar" --null --no-recursion -T "$d/untracked" || { say failed; exit 0; }',
        "fi",
        'rm -f "$d/untracked"',
        `(umask 077; tar -cf ${shellQuote(out)} -C "$d" .) || { say failed; exit 0; }`,
        `bytes=$(wc -c < ${shellQuote(out)} | tr -d " ")`,
        `[ "$bytes" -le ${limit} ] || { rm -f ${shellQuote(out)}; say toolarge; exit 0; }`,
        'say packed "$bytes"'
    ].join("\n");
}

/**
 * Put a pack into a checkout: its branch moves to the commit the work was on,
 * then the changes and new files go on top. Answers `applied`, `busy` (this
 * checkout has commits of its own), `conflict`, `nocheckout` or `failed`; on
 * anything but `applied` the checkout is left on the commit it was on.
 */
export function applyScript(workdir: string, pack: string): string {
    return [
        ...enter(workdir),
        'd=$(mktemp -d "${TMPDIR:-/tmp}/polaris-carry.XXXXXX") || { say failed; exit 0; }',
        `trap 'rm -rf "$d" ${shellQuote(pack)}' EXIT`,
        `tar -xf ${shellQuote(pack)} -C "$d" || { say failed; exit 0; }`,
        '[ -z "$(g rev-list -n 1 HEAD --not --remotes 2>/dev/null)" ] || { say busy; exit 0; }',
        'head=$(tr -cd "0-9a-f" < "$d/head")',
        "was=$(g rev-parse HEAD)",
        // A shallow checkout has to be given the commits the work stands on,
        // under a ref: the bundle is only taken where they are reachable.
        'want="$(cat "$d/needs")"; [ -f "$d/commits.bundle" ] || want="$head"',
        "n=0",
        "for sha in $want; do",
        '  case "$sha" in *[!0-9a-f]*) say failed; exit 0 ;; esac',
        "  n=$((n + 1))",
        '  if g cat-file -e "$sha^{commit}" 2>/dev/null; then g update-ref "refs/polaris/carry/$n" "$sha"',
        '  else g fetch -q --depth 50 origin "+$sha:refs/polaris/carry/$n" >/dev/null 2>&1 || { say failed; exit 0; }; fi',
        "done",
        'if [ -f "$d/commits.bundle" ]; then',
        '  g fetch -q "$d/commits.bundle" HEAD >/dev/null 2>&1 || { say failed; exit 0; }',
        "fi",
        // Nobody has worked here yet; what a setup script changed is kept aside.
        'if [ -n "$(g status --porcelain --untracked-files=no)" ]; then',
        "  g -c user.name=Polaris -c user.email=agent@polaris.invalid stash push -q >/dev/null 2>&1 || { say failed; exit 0; }",
        "fi",
        'g reset -q --hard "$head" || { say failed; exit 0; }',
        'back() { g reset -q --hard "$was"; say conflict; exit 0; }',
        '[ ! -s "$d/staged.patch" ] || g apply --index --binary --whitespace=nowarn "$d/staged.patch" >/dev/null 2>&1 || back',
        '[ ! -s "$d/unstaged.patch" ] || g apply --binary --whitespace=nowarn "$d/unstaged.patch" >/dev/null 2>&1 || back',
        'if [ -f "$d/untracked.tar" ]; then',
        // Only plain paths inside the checkout, never into git's own folder.
        '  if tar -tf "$d/untracked.tar" | grep -q -E "^/|(^|/)(\\.\\.|\\.git)(/|$)"; then back; fi',
        '  tar -xf "$d/untracked.tar" --no-same-owner || back',
        "fi",
        "g for-each-ref --format='delete %(refname)' refs/polaris/carry | g update-ref --stdin >/dev/null 2>&1",
        // Written as root in a container whose checkout is the agent's.
        'if [ "$(id -u)" = "0" ]; then owner=$(stat -c %u:%g .); find . ! -user "${owner%:*}" -exec chown -h "$owner" {} + 2>/dev/null; fi',
        "say applied"
    ].join("\n");
}
