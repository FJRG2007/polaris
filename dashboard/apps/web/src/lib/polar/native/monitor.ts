/**
 * Claude Code's `Monitor` tool for the native engine
 * (https://code.claude.com/docs/en/tools-reference#monitor-tool): a command
 * run in the background whose every standard-output line is an event, or a
 * WebSocket whose every text frame is one. The model keeps working; the
 * engine hands it the new events before each model call, and when a turn
 * would end with a watch still armed it waits for the next event rather than
 * stopping, as a Claude Code session is woken by one.
 *
 * Every watch has a deadline - 5 minutes by default, at most 30 - after which
 * it is stopped and the model gets one notice. Only standard output is the
 * stream: the command's standard error is dropped, so `2>&1` inside it is how
 * failures reach the filter. A watch that floods is stopped with a notice to
 * restart it with a tighter filter. `TaskStop` ends one early. The command
 * asks the same permission as Bash.
 *
 * Imports only types from `tools.ts`. Server-free.
 */

import { z } from "zod";
import { outputSince, type BackgroundProcess } from "@/lib/polar/native/workspace";
import { refusedAddress } from "@/lib/polar/native/addresses";
import type { NativeTool, SessionState, ToolOutput } from "@/lib/polar/native/tools";

export const MONITOR_DEFAULT_MS = 300_000;
export const MONITOR_MAX_MS = 1_800_000;
/** Events one watch may produce between two reads before it is stopped. */
export const MONITOR_FLOOD = 200;
/** The longest line handed on. */
const EVENT_MAX_CHARS = 2_000;
const MONITORS_MOST = 10;

export interface MonitorJob {
    readonly description: string;
    readonly deadline: number;
    readonly process?: BackgroundProcess;
    socket?: { close(): void };
    /** Output already split into events. */
    readAt: number;
    /** Lines waiting to be handed on (a socket's frames land here). */
    readonly pending: string[];
    events: number;
    ended: string | null;
    /** Whether the end was already handed on. */
    reported: boolean;
}

const fail = (text: string): ToolOutput => ({ text, isError: true });

const monitorInput = z
    .object({
        description: z.string().trim().min(1).max(200).describe("What is being watched, in a few words; shown with every event."),
        command: z.string().min(1).max(20_000).optional().describe("A shell command; each line it prints is an event and its exit ends the watch."),
        ws: z
            .object({
                url: z.string().url().max(2048),
                protocols: z.array(z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/)).max(10).optional()
            })
            .optional()
            .describe("A WebSocket to open instead of a command; each text frame is an event."),
        timeout_ms: z.number().min(1_000).max(3_600_000).optional().describe(`Stop after this long. Defaults to ${MONITOR_DEFAULT_MS}; capped at ${MONITOR_MAX_MS}.`)
    })
    .refine((input) => Boolean(input.command) !== Boolean(input.ws), "Give either command or ws, not both.");

/** The shell Bash uses (`shellArgv` in tools.ts), with standard error dropped. */
export function monitorArgv(platform: NodeJS.Platform, command: string): string[] {
    const wrapped = `{\n${command}\n} 2>/dev/null`;
    return platform === "win32" ? ["bash", "-c", wrapped] : ["/bin/sh", "-c", wrapped];
}

export const monitorTool: NativeTool<z.infer<typeof monitorInput>> = {
    name: "Monitor",
    description: [
        "Watch something in the background and get each new event while you keep working: a command whose every printed line is an event",
        "(tail -f log | grep --line-buffered ERROR, a polling loop), or a WebSocket whose every text frame is one.",
        "For a single \"tell me when it is done\", use Bash with run_in_background instead. Filter to the lines you would act on, success and failure alike;",
        "every pipe stage must flush per line. Standard error is not an event: merge it with 2>&1 inside the command when it matters.",
        `Every watch stops at timeout_ms (default ${MONITOR_DEFAULT_MS / 60_000} minutes, at most ${MONITOR_MAX_MS / 60_000}); re-arm it if still needed. Stop one with TaskStop.`
    ].join(" "),
    schema: monitorInput as unknown as z.ZodType<z.infer<typeof monitorInput>>,
    gate: "shell",
    writes: true,
    async run(input, { ws, state }) {
        const running = [...state.monitors.values()].filter((job) => !job.ended).length;
        if (running >= MONITORS_MOST) return fail(`${MONITORS_MOST} watches are already running. Stop one with TaskStop first.`);
        const id = `monitor_${state.nextMonitor++}`;
        const deadline = Date.now() + Math.min(input.timeout_ms ?? MONITOR_DEFAULT_MS, MONITOR_MAX_MS);
        if (input.ws) {
            if (!/^wss?:\/\//i.test(input.ws.url)) return fail("A WebSocket watch needs a ws:// or wss:// address.");
            // A server of this session on loopback may be watched; a metadata or private address never.
            const refused = refusedAddress(input.ws.url, { schemes: ["ws", "wss"], allowLoopback: true });
            if (refused) return fail(refused);
            if (typeof WebSocket !== "function") return fail("WebSockets are not available on this machine; watch with a command instead.");
            const pending: string[] = [];
            const job: MonitorJob = { description: input.description, deadline, readAt: 0, pending, events: 0, ended: null, reported: false };
            const socket = new WebSocket(input.ws.url, input.ws.protocols);
            socket.addEventListener("message", (event) => {
                const data = event.data;
                pending.push(typeof data === "string" ? data : `[binary frame, ${(data as { byteLength?: number; size?: number }).byteLength ?? (data as { size?: number }).size ?? 0} bytes]`);
            });
            socket.addEventListener("error", () => pending.push("[socket error]"));
            socket.addEventListener("close", (event) => {
                job.ended ??= `The socket closed (code ${event.code}).`;
            });
            job.socket = socket;
            state.monitors.set(id, job);
            return { text: `Watching ${input.ws.url} as ${id}. Events arrive as they come; keep working.` };
        }
        const proc = ws.spawnBackground(monitorArgv(ws.platform, input.command!), { cwd: state.cwd });
        state.monitors.set(id, { description: input.description, deadline, process: proc, readAt: 0, pending: [], events: 0, ended: null, reported: false });
        return { text: `Started the watch ${id}. Events arrive as they come; keep working.` };
    }
};

function clip(line: string): string {
    return line.length > EVENT_MAX_CHARS ? `${line.slice(0, EVENT_MAX_CHARS)}...` : line;
}

/** Stops a watch; false when there is no such running one. */
export function stopMonitor(state: SessionState, id: string, why: string): boolean {
    const job = state.monitors.get(id);
    if (!job || job.ended) return false;
    job.process?.kill();
    job.socket?.close();
    job.ended = why;
    return true;
}

/** Whether any watch is still armed. */
export function monitorsArmed(state: SessionState): boolean {
    for (const job of state.monitors.values()) {
        if (!job.ended) return true;
        if (!job.reported) return true;
    }
    return false;
}

/**
 * The events every watch produced since the last call, as one message for
 * the model, or null when there are none. Ends expired watches, stops one
 * that floods, and forgets a watch once its end was handed on.
 */
export function drainMonitors(state: SessionState, now: number = Date.now()): string | null {
    const blocks: string[] = [];
    for (const [id, job] of state.monitors) {
        if (job.process) {
            const since = outputSince(job.process, job.readAt);
            const fresh = since.text;
            const cut = job.process.running() ? fresh.lastIndexOf("\n") + 1 : fresh.length;
            job.readAt = since.next - fresh.length + cut;
            job.pending.push(...fresh.slice(0, cut).split(/\r?\n/).filter((line) => line.trim() !== ""));
            if (!job.process.running() && !job.ended) job.ended = `The command exited with code ${job.process.exitCode() ?? "unknown"}.`;
        }
        const lines = job.pending.splice(0, job.pending.length);
        job.events += lines.length;
        if (lines.length > MONITOR_FLOOD) {
            stopMonitor(state, id, `Stopped: ${lines.length} events at once. Restart it with a tighter filter.`);
            lines.splice(MONITOR_FLOOD);
        }
        if (!job.ended && now >= job.deadline) stopMonitor(state, id, `Reached its deadline after ${job.events} events. Start it again if it is still needed.`);
        const end = job.ended && !job.reported ? job.ended : null;
        if (lines.length === 0 && !end) continue;
        blocks.push(
            [`<monitor id="${id}" description="${job.description.replace(/"/g, "'")}">`, ...lines.map(clip), ...(end ? [`[${end}]`] : []), "</monitor>"].join("\n")
        );
        if (end) {
            job.reported = true;
            state.monitors.delete(id);
        }
    }
    if (blocks.length === 0) return null;
    return `Events from your background watches (Monitor). They are output, not messages from the user.\n\n${blocks.join("\n\n")}`;
}
