/**
 * A copy of a Redis is written beside the server, never by stopping it, and only a
 * snapshot that began after it was asked for and ended well is copied. The command
 * runs here in a real shell, against a stand-in `redis-cli`.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { redisSnapshotShell } from "@/lib/backups/sources/redis-snapshot";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";

let dir = "";

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "redis-snapshot-"));
    writeFileSync(join(dir, "dump.rdb"), "data");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** `answers`: what the stand-in replies, a `case` branch per command. `$n` is how many
 *  times that command has been asked. */
function copy(answers: readonly string[]) {
    const asked = join(dir, "asked");
    writeFileSync(
        join(dir, "redis-cli"),
        [
            "#!/bin/sh",
            "shift",
            `echo "$*" >> "${asked}"`,
            `n=$(grep -c "^$1" "${asked}")`,
            'case "$1" in',
            ...answers,
            "esac"
        ].join("\n")
    );
    writeFileSync(join(dir, "sleep"), "#!/bin/sh\n");
    chmodSync(join(dir, "redis-cli"), 0o755);
    chmodSync(join(dir, "sleep"), 0o755);
    const command = redisSnapshotShell(join(dir, "copy.rdb")).replace("/data/", `${dir}/`);
    const ran = spawnSync("sh", ["-c", command], {
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
        encoding: "utf8",
        timeout: 20_000
    });
    return {
        code: ran.status,
        said: ran.stdout,
        copied: existsSync(join(dir, "copy.rdb")),
        asked: readFileSync(asked, "utf8").trim().split("\n")
    };
}

const info = (saving: 0 | 1, last = "ok") =>
    `printf 'rdb_bgsave_in_progress:${saving}\\r\\naof_rewrite_in_progress:0\\r\\nrdb_last_bgsave_status:${last}\\r\\n'`;
const STARTED = 'BGSAVE) echo "Background saving started" ;;';

describe.skipIf(process.platform === "win32")("a copy of a Redis", () => {
    it("is saved in the background, and waited for", () => {
        const run = copy([
            `INFO) if [ "$n" = 2 ]; then ${info(1)}; else ${info(0)}; fi ;;`,
            STARTED
        ]);
        expect(run).toMatchObject({ code: 0, copied: true });
        expect(run.asked).toEqual([
            "INFO persistence",
            "BGSAVE",
            "INFO persistence",
            "INFO persistence"
        ]);
    });

    it("waits for a save already under way, and then makes its own", () => {
        const run = copy([
            `INFO) if [ "$n" = 1 ]; then ${info(1)}; else ${info(0)}; fi ;;`,
            STARTED
        ]);
        expect(run.copied).toBe(true);
        expect(run.asked.slice(0, 3)).toEqual(["INFO persistence", "INFO persistence", "BGSAVE"]);
    });

    it("copies nothing when Redis could not write it", () => {
        const run = copy([`INFO) ${info(0, "err")} ;;`, STARTED]);
        expect(run).toMatchObject({ code: 1, copied: false });
    });

    it("copies nothing when Redis refused, and says what it said", () => {
        const run = copy(['*) echo "NOAUTH Authentication required." ;;']);
        expect(run).toMatchObject({ code: 1, copied: false });
        expect(run.said).toContain("NOAUTH");
    });

    it("saves the old way when there is no memory for a second process", () => {
        const run = copy([
            `INFO) ${info(0)} ;;`,
            'BGSAVE) echo "ERR Can\'t BGSAVE: fork: Cannot allocate memory" ;;',
            "SAVE) echo OK ;;"
        ]);
        expect(run).toMatchObject({ code: 0, copied: true });
    });
});
