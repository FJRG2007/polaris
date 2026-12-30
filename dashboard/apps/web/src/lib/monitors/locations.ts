/**
 * Checking from more than one place: this Polaris (`local`) and the servers it
 * manages. What is run on a server, how its answer reads, and how the places
 * add up. Pure; `remote.ts` does the running.
 */

import { quoteArgv } from "@polaris/deploy";
import { statusMatches, type CheckError, type CheckOutcome, type CheckSpec } from "./checks";

export const LOCAL = "local";
export const MAX_LOCATIONS = 5;
/** The kinds a server can run with what every Linux server carries. */
export const REMOTE_KINDS: readonly string[] = ["http", "tcp", "ping", "icmp"];

/** Whether anything but this Polaris is asked. */
export const isRemote = (locations: readonly string[] | undefined) =>
    Boolean(locations?.some((place) => place !== LOCAL));

/** A TCP connect, timed. Host and port arrive as arguments, never as script. */
const CONNECT =
    'start=$(date +%s%N); exec 3<>"/dev/tcp/$1/$2" && echo $(( ($(date +%s%N) - start) / 1000000 ))';

/** The command line that runs one check on a server. */
export function remoteCommand(spec: CheckSpec): string {
    const seconds = String(Math.ceil(spec.timeoutMs / 1000));
    if (spec.kind === "http") {
        return quoteArgv([
            "curl",
            "-sS",
            "-o",
            "/dev/null",
            "--noproxy",
            "*",
            "--proto",
            "=http,https",
            ...(spec.followRedirects ? ["-L", "--max-redirs", "5"] : []),
            ...(spec.method === "HEAD" ? ["-I"] : []),
            "--max-time",
            seconds,
            "-w",
            "%{http_code} %{time_total}",
            spec.target
        ]);
    }
    if (spec.kind === "icmp") {
        return quoteArgv(["ping", "-n", "-c", "1", "-W", seconds, "--", spec.target]);
    }
    return quoteArgv([
        "timeout",
        seconds,
        "bash",
        "-c",
        CONNECT,
        "connect",
        spec.target.replace(/^\[|\]$/g, ""),
        String(spec.port ?? 443)
    ]);
}

const failed = (error: CheckError): CheckOutcome => ({ ok: false, latencyMs: null, error });

/** Null when the server could not run the check at all (no such tool). */
export function readRemote(spec: CheckSpec, code: number, output: string): CheckOutcome | null {
    if (code === 126 || code === 127) return null;
    let latencyMs: number;
    if (spec.kind === "http") {
        if (code !== 0) {
            return failed(
                code === 28
                    ? "timeout"
                    : code === 6
                      ? "unresolved"
                      : code === 60 || code === 35
                        ? "tls"
                        : code === 47
                          ? "redirects"
                          : "refused"
            );
        }
        const read = /(\d{3}) ([\d.]+)\s*$/.exec(output);
        if (!read) return null;
        if (!statusMatches(Number(read[1]), spec.expectStatus)) return failed("status");
        latencyMs = Math.round(Number(read[2]) * 1000);
    } else if (spec.kind === "icmp") {
        const read = /time[=<]([\d.]+) ?ms/.exec(output);
        if (code !== 0 || !read) return failed("timeout");
        latencyMs = Math.round(Number(read[1]));
    } else {
        const read = /(\d+)\s*$/.exec(output);
        if (code !== 0 || !read) return failed(code === 124 ? "timeout" : "refused");
        latencyMs = Number(read[1]);
    }
    if (spec.maxLatencyMs && latencyMs > spec.maxLatencyMs) {
        return { ok: false, latencyMs, error: "slow" };
    }
    return { ok: true, latencyMs, error: null };
}

/**
 * Down only when more than half of the places that answered say so, so one
 * place's own trouble does not page anybody. Null when none answered.
 */
export function combine(seen: readonly (CheckOutcome | null)[]): CheckOutcome | null {
    const answered = seen.filter((outcome) => outcome !== null);
    if (answered.length === 0) return null;
    const bad = answered.filter((outcome) => !outcome.ok);
    if (bad.length * 2 > answered.length) return bad[0]!;
    return answered.find((outcome) => outcome.ok)!;
}
