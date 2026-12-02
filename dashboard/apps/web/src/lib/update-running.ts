/**
 * When the running build arrived here, which build it replaced, and when it was
 * built - the dates the Updates screen shows beside the running commit.
 *
 * Nothing recorded the moment an update landed: the installed range
 * (`update-installed`) is settled by the first update check after it, which can
 * be hours later. So every dashboard notes its own build at startup in one row,
 * `updates.runningBuild`, and moves it on only when the build changes. The date
 * written is the moment this process started - the restart an update is - so a
 * row written late, because the database was not answering at boot, still says
 * when the build began serving rather than when somebody happened to look.
 *
 * An install that predates the row has none, so the first build to write it
 * cannot name the one before it: that is said as unknown on screen, never
 * guessed. The build date is the compiled output's own stamp (`.next/BUILD_ID`
 * is written by the build and its time survives into the image), or the
 * registry's date for the published image when this is exactly that image.
 */

import { z } from "zod";
import { join } from "node:path";
import { stat } from "node:fs/promises";
import { installedRange } from "@/lib/update-installed";
import { getSetting, swapSetting } from "@/lib/setting-store";

const KEY = "updates.runningBuild";
const SHA = /^[0-9a-f]{7,40}$/i;

/** What the Updates screen says about the running build's dates. */
export interface RunningBuild {
    /** When this build started serving here (ISO 8601); null when not recorded. */
    readonly since: string | null;
    /** Short SHA of the build it replaced; null when not known. */
    readonly from: string | null;
    /** When this build was built (ISO 8601); null when nothing says. */
    readonly builtAt: string | null;
}

const rowSchema = z.object({
    sha: z.string().regex(SHA),
    since: z.string().datetime(),
    from: z.string().regex(SHA).nullable()
});

type Row = z.infer<typeof rowSchema>;

function parseRow(raw: string | null): Row | null {
    if (!raw) return null;
    try {
        const parsed = rowSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

function same(a: string, b: string): boolean {
    return a.slice(0, 7).toLowerCase() === b.slice(0, 7).toLowerCase();
}

/** When this process started: the restart that put the running build in place. */
export function processStartedAt(): Date {
    return new Date(Date.now() - process.uptime() * 1000);
}

/** How many times a write lost to another container is read again. */
const ATTEMPTS = 3;

/**
 * Note the build serving now. A row for the same build is left as it is, so a
 * plain restart keeps the date of the update; a different build replaces it and
 * names the build it replaced. Answers the row as it stands.
 */
export async function noteRunningBuild(
    running: string | null | undefined,
    startedAt: Date = processStartedAt()
): Promise<Row | null> {
    const sha = (running ?? "").trim();
    if (!SHA.test(sha)) return null;
    for (let attempt = 0; ; attempt += 1) {
        const raw = await getSetting(KEY);
        const row = parseRow(raw);
        if (row && same(row.sha, sha)) return row;
        const next: Row = { sha, since: startedAt.toISOString(), from: row?.sha ?? null };
        if (await swapSetting(KEY, raw, JSON.stringify(next))) return next;
        if (attempt + 1 >= ATTEMPTS) return null;
    }
}

/** When the compiled output was built, from the stamp the build writes. */
export async function builtAt(dir: string = process.cwd()): Promise<string | null> {
    try {
        const info = await stat(join(dir, ".next", "BUILD_ID"));
        return Number.isFinite(info.mtimeMs) && info.mtimeMs > 0 ? info.mtime.toISOString() : null;
    } catch {
        return null;
    }
}

/** The row and the build date change only with the build; read again this often. */
const MEMO_MS = 60_000;
let memo: { at: number; sha: string; value: RunningBuild } | null = null;

/**
 * The running build's dates. `published` is the registry's date for the image
 * an update would install, used as the build date only when that image is this
 * build and the compiled output carries no stamp of its own.
 */
export async function runningBuild(
    running: string | null | undefined,
    published: { readonly sha: string | null; readonly at: string | null } = { sha: null, at: null },
    now = Date.now()
): Promise<RunningBuild> {
    const sha = (running ?? "").trim();
    if (!SHA.test(sha)) return { since: null, from: null, builtAt: null };
    if (!memo || memo.sha !== sha || now - memo.at >= MEMO_MS) {
        const [row, built] = await Promise.all([noteRunningBuild(sha).catch(() => null), builtAt()]);
        // The first build to keep the row cannot name the one before it; the
        // range an earlier install recorded can, when it ends at this build.
        const from =
            row?.from ?? (await installedRange(sha).catch(() => ({ from: null, to: null }))).from ?? null;
        const value = { since: row?.since ?? null, from: from ? from.slice(0, 7) : null, builtAt: built };
        memo = { at: now, sha, value };
    }
    const fallback = published.sha && published.at && same(published.sha, sha) ? published.at : null;
    return { since: memo.value.since, from: memo.value.from, builtAt: memo.value.builtAt ?? fallback };
}

/** Forget the memo, for tests. */
export function resetRunningBuild(): void {
    memo = null;
}
