/**
 * The commands a program ran on a session's machine (the API and the MCP
 * tools), as the machine still holds them: each leaves a folder with what was
 * run and how it ended, kept a day. Pure.
 */

/** Where every command run this way keeps its files, on the machine. */
export const EXEC_ROOT = "/tmp/polaris-exec";

/** The newest ones one list carries. */
export const RUNS_MOST = 30;

export interface SessionRun {
    readonly id: string;
    /** Null while it is still going, or when it went with the machine. */
    readonly exitCode: number | null;
    /** The first part of what was run. */
    readonly command: string;
}

/** One line a command: id, exit code or `-`, and its start as base64. `$1` is the
 *  folder they are kept in. */
export const RUNS_SCRIPT = `cd "$1" 2>/dev/null || exit 0
ls -1t | head -n ${RUNS_MOST} | while read -r id; do
  [ -f "$id/cmd" ] || continue
  code=-; [ -f "$id/code" ] && code="$(cat "$id/code")"
  printf '%s %s %s\\n' "$id" "$code" "$(head -c 200 "$id/cmd" | base64 | tr -d '\\n')"
done`;

export function readRuns(output: string): SessionRun[] {
    const runs: SessionRun[] = [];
    for (const line of output.split("\n")) {
        const row = /^([0-9a-f]{24}) (\d{1,3}|-) ([A-Za-z0-9+/=]*)$/.exec(line.trim());
        if (!row) continue;
        runs.push({
            id: row[1]!,
            exitCode: row[2] === "-" ? null : Number(row[2]),
            command: Buffer.from(row[3]!, "base64").toString("utf8")
        });
    }
    return runs;
}
