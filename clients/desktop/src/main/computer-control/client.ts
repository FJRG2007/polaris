/**
 * A helper that stays running and answers one request a line, tab separated,
 * with one line of JSON: `{"id":1,"value":...}` or `{"id":1,"error":true}`.
 * The Windows and macOS helpers both speak it.
 */

import { z } from "zod";
import type { Eye } from "./engine";
import { createInterface } from "node:readline";
import * as view from "@/shared/computer-screen";
import type { PixelRect } from "@/shared/remote-control";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

const REQUEST_TIMEOUT_MS = 20_000;

export interface HelperClient {
    request(command: string, ...args: (string | number)[]): Promise<unknown>;
    close(): void;
}

/** Started on first use and kept warm; a helper that dies is started again. */
export function helperClient(spawnHelper: () => ChildProcessWithoutNullStreams, onEvent: (event: string) => void): HelperClient {
    let child: ChildProcessWithoutNullStreams | null = null;
    let next = 0;
    const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout; }>();
    const fail = () => {
        child?.kill();
        child = null;
        for (const entry of waiting.values()) {
            clearTimeout(entry.timer);
            entry.reject(new Error("the screen helper stopped"));
        }
        waiting.clear();
    };
    const start = () => {
        if (child) return child;
        const started = spawnHelper();
        child = started;
        createInterface({ input: started.stdout }).on("line", (line) => {
            let message: { id?: number; value?: unknown; error?: boolean; event?: string; };
            try {
                message = JSON.parse(line) as typeof message;
            } catch {
                return;
            }
            if (message.event) onEvent(message.event);
            const entry = message.id === undefined ? undefined : waiting.get(message.id);
            if (!entry) return;
            waiting.delete(message.id!);
            clearTimeout(entry.timer);
            if (message.error) entry.reject(new Error("the screen helper could not answer"));
            else entry.resolve(message.value);
        });
        started.stderr.on("data", () => undefined);
        started.stdin.on("error", () => undefined);
        const gone = () => {
            if (child === started) fail();
        };
        started.once("exit", gone);
        started.once("error", gone);
        return started;
    };
    return {
        request: (command, ...args) =>
            new Promise<unknown>((resolve, reject) => {
                const id = ++next;
                const helper = start();
                const timer = setTimeout(fail, REQUEST_TIMEOUT_MS);
                waiting.set(id, { resolve, reject, timer });
                helper.stdin.write(`${[command, id, ...args].join("\t")}\n`);
            }),
        close: () => {
            child?.stdin.end();
            fail();
        }
    };
}

export const rects = (list: readonly PixelRect[]) => list.map((r) => [r.x, r.y, r.width, r.height].map(Math.round).join(",")).join(";") || "-";

/** The looking half of a helper; how a screenshot is taken is each system's own. */
export function helperEye(client: HelperClient, capture: Eye["capture"]): Eye {
    return {
        windows: async () => view.parseWindows(await client.request("windows")),
        tree: async (handle) => view.parseElements(await client.request("tree", handle)),
        capture,
        state: async () => view.parseState(await client.request("state")),
        focus: async (handle) => void (await client.request("focus", handle)),
        page: async (handle) => {
            const urls = z.array(z.string()).safeParse(await client.request("page", handle));
            return urls.success ? urls.data : [];
        }
    };
}
