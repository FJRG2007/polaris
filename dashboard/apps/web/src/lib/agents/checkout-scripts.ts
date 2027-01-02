/**
 * The shell behind working on a session's checkout by hand: writing a file,
 * moving files about, and git's own steps from staging to a push.
 *
 * Every script is text built here from checked values, each quoted, and says
 * how it went on one marked line that a parser below reads. Nothing takes a
 * path out of the checkout: the paths are relative and checked by the caller
 * (`checkoutPath`), and a folder on the way that is a link is refused, because
 * the agent works in the same folder and could have made one.
 */

import { problemFile } from "./extra-repos";
import { FORMAT_SCRIPT } from "./checkout-format";
import { DEFAULT_WORKDIR } from "./session-work";
import { shellPath, shellQuote } from "./session-hooks";

export const MARK = "@@polaris-checkout";

/** The longest a file written from the editor may be, the same as one shown. */
export const MAX_WRITE_BYTES = 512 * 1024;
/** How many paths one step takes. */
export const MAX_PATHS = 500;
/** What one command may print is cut at 16 KiB with no word of it, so the status
 *  is packed, and cut here where the reader can tell. */
const STATUS_PACKED_BYTES = 11_000;
const STATUS_BYTES = 400_000;
const SEARCH_BYTES = 300_000;
/** How much of a diff is read to word a commit message from. */
const DIFF_BYTES = 60_000;

const q = shellQuote;

function start(workdir: string): string[] {
    return [
        "export GIT_TERMINAL_PROMPT=0 GIT_LITERAL_PATHSPECS=1 LC_ALL=C GIT_OPTIONAL_LOCKS=0",
        `say() { printf '%s %s\\n' ${q(MARK)} "$1"; }`,
        `cd ${shellPath(workdir || DEFAULT_WORKDIR)} 2>/dev/null || { say nocheckout; exit 0; }`,
        "g() { git -c safe.directory='*' -c core.quotePath=false \"$@\"; }",
        // Whether a folder on the way to a path is a link, wherever it leads.
        'linked() { p=$1; while case $p in */*) true;; *) false;; esac; do p=${p%/*}; [ -L "$p" ] && return 0; done; return 1; }',
        // What a file is now: a hash of its bytes, or "-" when there is none.
        'version() { if [ -f "$1" ]; then git hash-object --no-filters -- "$1" 2>/dev/null || cksum < "$1" | tr " " .; else echo -; fi; }'
    ];
}

/** Prints the version a file has now, for a write to be checked against. */
export function versionScript(workdir: string, path: string): string {
    return [...start(workdir), `say "version $(version ${q(path)})"`].join("\n");
}

/**
 * Replaces a file with `text`, only if it is still the version the editor
 * opened. Written beside it and renamed over, so the agent never reads half a
 * file; the mode it had is kept.
 */
export function writeScript(input: {
    workdir: string;
    path: string;
    /** The version it was read at; "-" for a file that must not exist yet. */
    version: string;
    /** Written whatever is there now. */
    force: boolean;
    text: string;
    /** Formatted first, where the repository has a formatter. */
    format?: boolean;
}): string {
    const data = Buffer.from(input.text, "utf8")
        .toString("base64")
        .replace(/.{1,4096}/g, "$&\n");
    return [
        ...start(input.workdir),
        `f=${q(input.path)}; tmp="$f.polaris-$$"; how=typed`,
        "trap 'rm -f -- \"$tmp\" \"$tmp.neat\"' EXIT",
        '{ [ -L "$f" ] || linked "$f"; } && { say link; exit 0; }',
        '[ -d "$f" ] && { say folder; exit 0; }',
        'now=$(version "$f")',
        input.force ? ":" : `[ "$now" = ${q(input.version)} ] || { say "changed $now"; exit 0; }`,
        'case $f in */*) mkdir -p -- "${f%/*}" 2>/dev/null || { say failed; exit 0; };; esac',
        '[ -f "$f" ] && cp -p -- "$f" "$tmp" 2>/dev/null',
        "base64 -d > \"$tmp\" 2>/dev/null <<'POLARIS_FILE' || { say failed; exit 0; }",
        `${data}POLARIS_FILE`,
        ...(input.format
            ? [
                  FORMAT_SCRIPT,
                  'if neat < "$tmp" > "$tmp.neat" 2>/dev/null && [ -s "$tmp.neat" ] && ! cmp -s "$tmp" "$tmp.neat"; then',
                  // Into the file already there, which has the mode to keep.
                  'cat < "$tmp.neat" > "$tmp" && how=formatted || { say failed; exit 0; }',
                  "fi",
                  // It took a moment, in which the agent may have written too.
                  input.force
                      ? ":"
                      : `now=$(version "$f"); [ "$now" = ${q(input.version)} ] || { say "changed $now"; exit 0; }`
              ]
            : []),
        'mv -f -- "$tmp" "$f" 2>/dev/null || { say failed; exit 0; }',
        'say "written $(version "$f") $how"'
    ].join("\n");
}

export function makeFolderScript(workdir: string, path: string): string {
    return [
        ...start(workdir),
        `f=${q(path)}`,
        '{ [ -L "$f" ] || linked "$f"; } && { say link; exit 0; }',
        '[ -e "$f" ] && { say exists; exit 0; }',
        'mkdir -p -- "$f" 2>/dev/null && say done || say failed'
    ].join("\n");
}

/** Whether a file may be put at `path`: nothing on the way is a link, and
 *  what is there is only replaced when asked. */
export function uploadCheckScript(workdir: string, path: string, replace: boolean): string {
    return [
        ...start(workdir),
        `f=${q(path)}`,
        '{ [ -L "$f" ] || linked "$f"; } && { say link; exit 0; }',
        '[ -d "$f" ] && { say folder; exit 0; }',
        replace ? ":" : '[ -e "$f" ] && { say exists; exit 0; }',
        "say done"
    ].join("\n");
}

/** Moves or copies one file or folder, never over something already there. */
export function moveScript(input: {
    workdir: string;
    from: string;
    to: string;
    copy: boolean;
}): string {
    return [
        ...start(input.workdir),
        `from=${q(input.from)}; to=${q(input.to)}`,
        '{ linked "$from" || linked "$to"; } && { say link; exit 0; }',
        '[ -e "$from" ] || [ -L "$from" ] || { say gone; exit 0; }',
        '{ [ -e "$to" ] || [ -L "$to" ]; } && { say exists; exit 0; }',
        'case "$to/" in "$from/"*) say inside; exit 0;; esac',
        'case $to in */*) mkdir -p -- "${to%/*}" 2>/dev/null;; esac',
        input.copy
            ? 'cp -Rp -- "$from" "$to" 2>/dev/null && say done || say failed'
            : 'mv -- "$from" "$to" 2>/dev/null && say done || say failed'
    ].join("\n");
}

/** Deletes files and folders. What git does not have cannot be brought back,
 *  so the screen asks first. */
export function deleteScript(workdir: string, paths: readonly string[]): string {
    return [
        ...start(workdir),
        `for f in ${paths.map(q).join(" ")}; do`,
        "  case $f in .git|.git/*) say failed; exit 0;; esac",
        '  linked "$f" && { say link; exit 0; }',
        '  rm -rf -- "$f" 2>/dev/null || { say failed; exit 0; }',
        "done",
        "say done"
    ].join("\n");
}

/** What git says is staged, changed and new, with the branch and how far it is
 *  from the one it follows. NUL separated, in base64, so any name survives. */
export function statusScript(workdir: string, baseRef = ""): string {
    return [
        ...start(workdir),
        ...baseLines(baseRef),
        "g rev-parse --git-dir >/dev/null 2>&1 || { say nocheckout; exit 0; }",
        "dir=$(g rev-parse --git-dir)",
        "doing=none",
        '[ -d "$dir/rebase-merge" ] || [ -d "$dir/rebase-apply" ] && doing=rebase',
        '[ -f "$dir/MERGE_HEAD" ] && doing=merge',
        '[ -f "$dir/CHERRY_PICK_HEAD" ] && doing=pick',
        '[ -n "$(g remote 2>/dev/null)" ] && remote=yes || remote=no',
        "tmp=$(mktemp 2>/dev/null || echo /tmp/polaris-status-$$)",
        "trap 'rm -f \"$tmp\"' EXIT",
        'g status --porcelain=v2 --branch --untracked-files=all -z > "$tmp" 2>/dev/null || { say failed; exit 0; }',
        // How far the branch is behind the one it started from, as last fetched.
        'lag=0; [ -n "$base" ] && lag=$(g rev-list --count "HEAD..refs/remotes/origin/$base" 2>/dev/null || echo 0)',
        "shallow=$(g rev-parse --is-shallow-repository 2>/dev/null || echo false)",
        "subs=$(g submodule status 2>/dev/null | grep -c '^-')",
        "say \"status $doing $remote $(tr -cd '\\000' < \"$tmp\" | wc -c | tr -d ' ') $lag $shallow $subs $base\"",
        `head -c ${STATUS_BYTES} "$tmp" | gzip -c | head -c ${STATUS_PACKED_BYTES} | base64 | tr -d '\\n'`,
        "echo"
    ].join("\n");
}

/** The most lines of one file, so one generated file cannot fill the answer. */
const FOUND_PER_FILE = 200;

/** `$base`: the branch the work started from, or the remote's default one;
 *  empty when neither is a branch git accepts. */
function baseLines(baseRef: string): string[] {
    return [
        `base=${q(baseRef.replace(/^(refs\/(heads|remotes\/origin)\/|origin\/)/, ""))}`,
        '[ -n "$base" ] || base=$(g symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null | sed \'s#^origin/##\')',
        'g rev-parse --verify --quiet "refs/remotes/origin/$base" >/dev/null 2>&1 || base='
    ];
}

/** For each folder beside the checkout: "ok", or why it is not there. The
 *  folders are plain names (`storedExtraRepos`). */
export function extraStateScript(workdir: string, dirs: readonly string[]): string {
    return [
        ...start(workdir),
        "say repos",
        ...dirs.map(
            (dir) =>
                `if [ -d ${q(`../${dir}/.git`)} ]; then echo ${q(`${dir} ok`)}; else echo ${q(dir)} "$(head -c 20 ${q(`../${problemFile(dir)}`)} 2>/dev/null)"; fi`
        )
    ].join("\n");
}

export const BRING_STEPS = ["update", "history", "submodules"] as const;
export type BringStep = (typeof BRING_STEPS)[number];

/**
 * Brings into the checkout what a clone leaves out: the base branch's new
 * commits, the history a shallow clone cut, or the submodules. The remote's
 * address of a submodule comes from the repository, so only https is followed;
 * the session's sign-in answers for github.com alone.
 */
export function bringScript(workdir: string, step: BringStep, baseRef = ""): string {
    const failed = [
        "case $out in",
        "  *'403'*|*'Authentication failed'*|*'could not read Username'*|*'Permission'*) say denied;;",
        "  *'would be overwritten'*) say dirty;;",
        "  *) say failed;;",
        "esac"
    ];
    if (step === "history")
        return [
            ...start(workdir),
            '[ "$(g rev-parse --is-shallow-repository)" = true ] || { say done; exit 0; }',
            "out=$(g fetch --unshallow origin 2>&1) && { say done; exit 0; }",
            ...failed
        ].join("\n");
    if (step === "submodules")
        return [
            ...start(workdir),
            "helper=$(g config --get credential.https://github.com.helper)",
            'out=$(g -c protocol.allow=never -c protocol.https.allow=always -c "credential.https://github.com.helper=$helper" submodule update --init --recursive 2>&1) && { say done; exit 0; }',
            ...failed
        ].join("\n");
    return [
        ...start(workdir),
        ...baseLines(baseRef),
        '[ -n "$base" ] || { say failed; exit 0; }',
        'g fetch -q origin "+refs/heads/$base:refs/remotes/origin/$base" >/dev/null 2>&1',
        // A merge whose common commit the clone cut would not be a merge.
        'g merge-base HEAD "refs/remotes/origin/$base" >/dev/null 2>&1 || { say shallow; exit 0; }',
        "old=$(g rev-parse HEAD)",
        'out=$(g merge --no-edit "refs/remotes/origin/$base" 2>&1) && { say "done $old $(g rev-parse HEAD)"; exit 0; }',
        '[ -n "$(g diff --name-only --diff-filter=U)" ] && { say conflicts; exit 0; }',
        ...failed
    ].join("\n");
}

/** Takes the base branch back out, only while nothing was committed after it.
 *  `--keep` leaves uncommitted work where it is, and refuses rather than lose it. */
export function unbringScript(workdir: string, from: string, to: string): string {
    return [
        ...start(workdir),
        `[ "$(g rev-parse HEAD)" = ${q(to)} ] || { say behind; exit 0; }`,
        `g reset --keep ${q(from)} >/dev/null 2>&1 && { say done; exit 0; }`,
        "say dirty"
    ].join("\n");
}

/** Every line that matches, tracked files and new ones alike, packed. */
export function searchScript(
    workdir: string,
    input: {
        text: string;
        matchCase: boolean;
        word: boolean;
        regexp: boolean;
        specs: readonly string[];
    }
): string {
    const flags = [
        "-nIz --column --no-color --untracked",
        input.matchCase ? "" : "-i",
        input.word ? "-w" : "",
        input.regexp ? "-E" : "-F"
    ].join(" ");
    return [
        ...start(workdir),
        "unset GIT_LITERAL_PATHSPECS",
        "tmp=$(mktemp 2>/dev/null || echo /tmp/polaris-search-$$)",
        'trap \'rm -f "$tmp" "$tmp.err"\' EXIT',
        "command -v timeout >/dev/null 2>&1 && wait='timeout 20' || wait=",
        // Without the file the answer names, one long list would hide the rest.
        `$wait git -c safe.directory='*' -c core.quotePath=false grep ${flags} -e ${q(input.text)} -- ${input.specs.map(q).join(" ")} 2> "$tmp.err" | awk -F '\\0' '{ if (n[$1]++ < ${FOUND_PER_FILE}) print substr($0, 1, 2000) }' 2>/dev/null | head -c ${SEARCH_BYTES} > "$tmp"`,
        '[ ! -s "$tmp" ] && [ -s "$tmp.err" ] && { say pattern; exit 0; }',
        `gzip -c < "$tmp" | head -c ${STATUS_PACKED_BYTES + 1} > "$tmp.err"`,
        `[ "$(wc -c < "$tmp")" -ge ${SEARCH_BYTES} ] || [ "$(wc -c < "$tmp.err")" -gt ${STATUS_PACKED_BYTES} ] && cut=yes || cut=no`,
        'say "found $cut"',
        `head -c ${STATUS_PACKED_BYTES} "$tmp.err" | base64 | tr -d '\\n'`,
        "echo"
    ].join("\n");
}

export const GIT_STEPS = ["stage", "unstage", "discard"] as const;
export type GitStep = (typeof GIT_STEPS)[number];

/** Stages, unstages or throws away what changed in the working tree. */
export function pathsScript(workdir: string, step: GitStep, paths: readonly string[]): string {
    const list = paths.map(q).join(" ");
    const each =
        step === "stage"
            ? [`g add -A -- ${list} >/dev/null 2>&1 && say done || say failed`]
            : step === "unstage"
              ? [
                    "if g rev-parse --verify --quiet HEAD >/dev/null; then",
                    `  g reset -q HEAD -- ${list} >/dev/null 2>&1`,
                    `else g rm -rq --cached -- ${list} >/dev/null 2>&1; fi`,
                    "[ $? -eq 0 ] && say done || say failed"
                ]
              : [
                    // What is staged stays; the working copy goes back to it. A
                    // file git does not have yet is deleted.
                    `for f in ${list}; do`,
                    '  if g ls-files --error-unmatch -- "$f" >/dev/null 2>&1; then g checkout -q -- "$f" >/dev/null 2>&1',
                    '  else linked "$f" && { say link; exit 0; }; rm -f -- "$f"; fi || { say failed; exit 0; }',
                    "done",
                    "say done"
                ];
    return [...start(workdir), ...each].join("\n");
}

/**
 * What a commit would take, as a diff: what is staged, or everything when `all`
 * (new files included, staged on a copy of the index so nothing changes). Files
 * that usually hold secrets, and lockfiles, are left out of the text.
 */
/** Heads the recent commit messages that come before a diff. */
export const RECENT_MARK = "Recent commit messages of this repository, newest first:";

export function diffScript(
    workdir: string,
    input: {
        all: boolean;
        amend: boolean;
        /** The branch to compare with instead of the last commit: from where
         *  this one left it, as a pull request shows it. */
        against?: string;
    }
): string {
    const diff = "g diff --cached --no-color --no-ext-diff --no-textconv";
    const left = [".env*", "*.pem", "*.key", "*.lock", "package-lock.json", "pnpm-lock.yaml"]
        .map((name) => q(`:(exclude,glob)**/${name}`))
        .join(" ");
    return [
        ...start(workdir),
        "unset GIT_LITERAL_PATHSPECS",
        "dir=$(g rev-parse --git-dir 2>/dev/null) || { say nocheckout; exit 0; }",
        "tmp=$(mktemp -d 2>/dev/null) || { say failed; exit 0; }",
        "trap 'rm -rf -- \"$tmp\"' EXIT",
        input.against
            ? `b=${q(input.against)}; base=$(g merge-base HEAD "refs/remotes/origin/$b" 2>/dev/null || g merge-base HEAD "refs/heads/$b" 2>/dev/null || g rev-parse --verify --quiet "refs/remotes/origin/$b") || { say failed; exit 0; }`
            : input.amend
              ? "base=HEAD^"
              : "base=HEAD",
        // A repository with no commit yet, or none before the last one.
        'g rev-parse --verify --quiet "$base" >/dev/null || base=$(g hash-object -t tree /dev/null)',
        input.all
            ? '[ -f "$dir/index" ] && cp -- "$dir/index" "$tmp/index"; export GIT_INDEX_FILE="$tmp/index"; g add -A >/dev/null 2>&1'
            : ":",
        `{ ${diff} --stat "$base"; ${diff} "$base" -- . ${left}; } 2>/dev/null | head -c ${DIFF_BYTES} > "$tmp/diff"`,
        '[ -s "$tmp/diff" ] || { say nothing; exit 0; }',
        // First how this repository words its commits, for the new one to match.
        `{ echo "${RECENT_MARK}"; g log --no-merges --format=%s -n 12 2>/dev/null | cut -c1-200; echo; cat "$tmp/diff"; } > "$tmp/all"`,
        "say diff",
        `gzip -c < "$tmp/all" | head -c ${STATUS_PACKED_BYTES} | base64 | tr -d '\\n'`,
        "echo"
    ].join("\n");
}

/** The branches there are: the checkout's own, then those only the remote has. */
export function branchesScript(workdir: string): string {
    return [
        ...start(workdir),
        "g rev-parse --git-dir >/dev/null 2>&1 || { say nocheckout; exit 0; }",
        'say "branches $(g symbolic-ref --quiet --short HEAD)"',
        `g for-each-ref --sort=-committerdate --format='%(refname)' refs/heads refs/remotes/origin 2>/dev/null | head -n 2000 | gzip -c | head -c ${STATUS_PACKED_BYTES} | base64 | tr -d '\\n'`,
        "echo"
    ].join("\n");
}

/**
 * Moves the checkout to another branch, or makes one here. Refused where work
 * would be lost: changes the other branch would overwrite (git's own answer), a
 * merge or rebase half done, and commits on no branch.
 */
export function switchScript(workdir: string, name: string, create: boolean): string {
    return [
        ...start(workdir),
        "dir=$(g rev-parse --git-dir 2>/dev/null) || { say nocheckout; exit 0; }",
        `b=${q(name)}`,
        'case $b in -*) say badBranch; exit 0;; esac',
        'g check-ref-format "refs/heads/$b" 2>/dev/null || { say badBranch; exit 0; }',
        '{ [ -d "$dir/rebase-merge" ] || [ -d "$dir/rebase-apply" ] || [ -f "$dir/MERGE_HEAD" ] || [ -f "$dir/CHERRY_PICK_HEAD" ]; } && { say halfway; exit 0; }',
        'if ! g symbolic-ref --quiet HEAD >/dev/null && g rev-parse --verify --quiet HEAD >/dev/null; then',
        '  [ -n "$(g for-each-ref --contains HEAD --count=1 refs/heads refs/remotes refs/tags)" ] || { say unreferenced; exit 0; }',
        "fi",
        ...(create
            ? [
                  'g rev-parse --verify --quiet "refs/heads/$b" >/dev/null && { say exists; exit 0; }',
                  'out=$(g switch -q -c "$b" 2>&1) && { say done; exit 0; }'
              ]
            : ['out=$(g switch -q "$b" 2>&1) && { say done; exit 0; }']),
        "case $out in",
        "  *'would be overwritten'*) say dirty;;",
        "  *'already used by worktree'*|*'already checked out'*) say elsewhere;;",
        "  *) say failed;;",
        "esac"
    ].join("\n");
}

/** How many commits one page of the history holds. */
export const HISTORY_PAGE = 100;

/** One page of the history of the branches, newest first: a commit a line, its
 *  fields parted by U+001F. Fetches one more than a page, to say there is more. */
export function historyScript(workdir: string, skip: number): string {
    return [
        ...start(workdir),
        "g rev-parse --git-dir >/dev/null 2>&1 || { say nocheckout; exit 0; }",
        "tmp=$(mktemp 2>/dev/null || echo /tmp/polaris-history-$$)",
        "trap 'rm -f \"$tmp\"' EXIT",
        "g rev-parse --verify --quiet HEAD >/dev/null || { say history; exit 0; }",
        `g log --date-order -n ${HISTORY_PAGE + 1} --skip=${Math.max(0, Math.trunc(skip))} --format='%h%x1f%p%x1f%an%x1f%at%x1f%D%x1f%<(100,trunc)%s' HEAD --branches --remotes=origin -- > "$tmp" 2>/dev/null || { say failed; exit 0; }`,
        "say history",
        `gzip -c < "$tmp" | head -c ${STATUS_PACKED_BYTES} | base64 | tr -d '\\n'`,
        "echo"
    ].join("\n");
}

/** One commit: who, what it says, which files and the change itself. */
export function commitShowScript(workdir: string, commit: string): string {
    return [
        ...start(workdir),
        "tmp=$(mktemp 2>/dev/null || echo /tmp/polaris-show-$$)",
        "trap 'rm -f \"$tmp\"' EXIT",
        `g rev-parse --verify --quiet ${q(`${commit}^{commit}`)} >/dev/null || { say gone; exit 0; }`,
        `g show --no-color --no-ext-diff --no-textconv -m --first-parent --stat --patch --format=medium ${q(commit)} -- 2>/dev/null | head -c ${DIFF_BYTES} > "$tmp"`,
        "say diff",
        `gzip -c < "$tmp" | head -c ${STATUS_PACKED_BYTES} | base64 | tr -d '\\n'`,
        "echo"
    ].join("\n");
}

/** How many ignored files and linked folders are named, and how many entries
 *  of one folder. */
const UNLISTED_MOST = 1000;

/**
 * What the list of files leaves out. Without a folder, every ignored file or
 * folder ("I") and every link to a folder ("L"), folders ending in "/" and not
 * gone into. With one, what is directly in it. A folder that leads out of the
 * checkout is refused.
 */
export function unlistedScript(workdir: string, folder: string): string {
    const find = folder
        ? [
              `f=${q(folder)}`,
              '[ -d "$f" ] || { say gone; exit 0; }',
              'case "$(cd -- "$f" 2>/dev/null && pwd -P)/" in "$(pwd -P)"/*) ;; *) say outside; exit 0;; esac',
              'cd -- "$f" || { say failed; exit 0; }',
              'for p in .* *; do case $p in .|..|.git) continue;; esac; { [ -e "$p" ] || [ -L "$p" ]; } || continue; [ -d "$p" ] && p=$p/; printf "I%s\\n" "$p"; done > "$tmp"'
          ]
        : [
              "{",
              "$wait git -c safe.directory='*' -c core.quotePath=false ls-files -oi --exclude-standard --directory 2>/dev/null |",
              `  head -n ${UNLISTED_MOST} | while IFS= read -r p; do case $p in */) ;; *) [ -d "$p" ] && p=$p/;; esac; printf 'I%s\\n' "$p"; done`,
              "{ g ls-files -s | sed -n 's/^120000 [0-9a-f]* [0-9]\t//p'; g ls-files -o --exclude-standard; } 2>/dev/null |",
              `  head -n ${UNLISTED_MOST} | while IFS= read -r p; do [ -L "$p" ] && [ -d "$p" ] && printf 'L%s/\\n' "$p"; done`,
              '} > "$tmp"'
          ];
    return [
        ...start(workdir),
        "tmp=$(mktemp 2>/dev/null || echo /tmp/polaris-unlisted-$$)",
        "trap 'rm -f \"$tmp\"' EXIT",
        "command -v timeout >/dev/null 2>&1 && wait='timeout 20' || wait=",
        ...find,
        "say unlisted",
        `head -n ${UNLISTED_MOST} "$tmp" | gzip -c | head -c ${STATUS_PACKED_BYTES} | base64 | tr -d '\\n'`,
        "echo"
    ].join("\n");
}

/** Who last wrote each line of a file, as it is on disk. */
export function blameScript(workdir: string, path: string): string {
    return [
        ...start(workdir),
        `[ -f ${q(path)} ] && [ ! -L ${q(path)} ] && ! linked ${q(path)} || { say gone; exit 0; }`,
        `g ls-files --error-unmatch -- ${q(path)} >/dev/null 2>&1 || { say untracked; exit 0; }`,
        "tmp=$(mktemp 2>/dev/null || echo /tmp/polaris-blame-$$)",
        "trap 'rm -f \"$tmp\"' EXIT",
        `g blame --porcelain -- ${q(path)} > "$tmp" 2>/dev/null || { say failed; exit 0; }`,
        "say blame",
        `gzip -c < "$tmp" | head -c ${STATUS_PACKED_BYTES} | base64 | tr -d '\\n'`,
        "echo"
    ].join("\n");
}

export const HALFWAY_STEPS = ["continue", "abort"] as const;
export type HalfwayStep = (typeof HALFWAY_STEPS)[number];

/** Finishes, or gives up on, the merge, rebase or cherry-pick git is halfway
 *  through. A rebase that stops at a later conflict says "paused". */
export function halfwayScript(workdir: string, step: HalfwayStep): string {
    return [
        ...start(workdir),
        "dir=$(g rev-parse --git-dir 2>/dev/null) || { say nocheckout; exit 0; }",
        "export GIT_EDITOR=true",
        'if [ -d "$dir/rebase-merge" ] || [ -d "$dir/rebase-apply" ]; then kind=rebase',
        'elif [ -f "$dir/MERGE_HEAD" ]; then kind=merge',
        'elif [ -f "$dir/CHERRY_PICK_HEAD" ]; then kind=cherry-pick',
        "else say nothing; exit 0; fi",
        ...(step === "abort"
            ? ['g "$kind" --abort >/dev/null 2>&1 && say done || say failed']
            : [
                  '[ -n "$(g ls-files --unmerged | head -c 1)" ] && { say conflicts; exit 0; }',
                  'out=$(g "$kind" --continue 2>&1) && { say done; exit 0; }',
                  '[ -n "$(g ls-files --unmerged | head -c 1)" ] && { say paused; exit 0; }',
                  "say refused",
                  'printf \'%s\\n\' "$out" | tail -c 2000'
              ])
    ].join("\n");
}

/** Commits what is staged, or everything when `all`. Signed as the checkout is
 *  set up to, which is the person the session belongs to. */
export function commitScript(input: {
    workdir: string;
    message: string;
    all: boolean;
    amend: boolean;
}): string {
    const encoded = Buffer.from(input.message, "utf8").toString("base64");
    return [
        ...start(input.workdir),
        '[ -n "$(g ls-files --unmerged | head -c 1)" ] && { say conflicts; exit 0; }',
        input.all ? "g add -A >/dev/null 2>&1" : ":",
        input.amend ? ":" : "g diff --cached --quiet 2>/dev/null && { say nothing; exit 0; }",
        `out=$(printf %s ${q(encoded)} | base64 -d | g commit -q ${input.amend ? "--amend " : ""}-F - 2>&1) && say "done $(g rev-parse --short HEAD)" || { say refused; printf '%s\\n' "$out" | tail -c 2000; }`
    ].join("\n");
}

export const SYNC_STEPS = ["fetch", "pull", "push"] as const;
export type SyncStep = (typeof SYNC_STEPS)[number];

/** Talks to the remote with the session's own sign-in. A pull only moves
 *  forward, and a push never overwrites what somebody else pushed, nor goes to
 *  the branch the remote calls its default when `keepDefault`. */
export function syncScript(workdir: string, step: SyncStep, keepDefault = false): string {
    const command =
        step === "fetch"
            ? "g fetch --prune origin"
            : step === "pull"
              ? "g pull --ff-only"
              : 'g push -u origin "HEAD:refs/heads/$branch"';
    return [
        ...start(workdir),
        "branch=$(g symbolic-ref --quiet --short HEAD) || { say detached; exit 0; }",
        ...(step === "push" && keepDefault
            ? [
                  // The remote says which one it is; what the clone remembers
                  // stands in when it does not answer.
                  "main=$(g ls-remote --symref origin HEAD 2>/dev/null | sed -n 's#^ref: refs/heads/\\([^[:space:]]*\\).*#\\1#p')",
                  "[ -n \"$main\" ] || main=$(g symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null | sed 's#^origin/##')",
                  '[ "$branch" = "$main" ] && { say protected; exit 0; }'
              ]
            : []),
        `out=$(${command} 2>&1) && { say done; exit 0; }`,
        "case $out in",
        "  *'fetch first'*|*'non-fast-forward'*|*'[rejected]'*) say behind;;",
        "  *'Not possible to fast-forward'*|*'divergent'*) say diverged;;",
        "  *'would be overwritten'*) say dirty;;",
        "  *'no tracking information'*) say untracked;;",
        "  *'protected branch'*|*'GH006'*|*'GH013'*) say protected;;",
        "  *'403'*|*'Authentication failed'*|*'could not read Username'*|*'Permission'*) say denied;;",
        "  *) say failed;;",
        "esac"
    ].join("\n");
}

/** The word after the mark and what follows it, or null when it never spoke. */
export function saidBy(output: string): { word: string; rest: string; after: string } | null {
    const at = output.indexOf(`${MARK} `);
    if (at === -1) return null;
    const end = output.indexOf("\n", at);
    const line = output.slice(at + MARK.length + 1, end === -1 ? undefined : end).trim();
    const [word = "", ...rest] = line.split(" ");
    return { word, rest: rest.join(" "), after: end === -1 ? "" : output.slice(end + 1).trim() };
}
