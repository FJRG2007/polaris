/**
 * Discord's local IPC transport (discord.com/developers/docs/topics/rpc, "RPC
 * over IPC"): a named pipe on Windows, a Unix socket elsewhere, carrying
 * frames of a little-endian int32 opcode, a little-endian int32 length and
 * that many bytes of JSON.
 *
 * Pure apart from `openDiscordPipe`, which takes the connect function, so the
 * framing and the path order are tested without a Discord.
 */

import { join } from "node:path";

export const OP = { handshake: 0, frame: 1, close: 2, ping: 3, pong: 4 } as const;

export type Opcode = (typeof OP)[keyof typeof OP];

/** Discord's own frames stay far below this; a larger length is a corrupt stream, not a message. */
export const MAX_FRAME_BYTES = 1024 * 1024;

export interface Frame {
    readonly op: number;
    readonly payload: unknown;
}

export function encodeFrame(op: Opcode, payload: unknown): Buffer {
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const header = Buffer.alloc(8);
    header.writeInt32LE(op, 0);
    header.writeInt32LE(body.length, 4);
    return Buffer.concat([header, body]);
}

/** Reassembles frames from chunks as the pipe hands them over, split or joined anywhere. */
export class FrameReader {
    private pending: Buffer = Buffer.alloc(0);

    /** The whole frames `chunk` completes. Throws on a length past MAX_FRAME_BYTES or a body that is not JSON. */
    push(chunk: Buffer): Frame[] {
        this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
        const frames: Frame[] = [];
        while (this.pending.length >= 8) {
            const op = this.pending.readInt32LE(0);
            const length = this.pending.readInt32LE(4);
            if (length < 0 || length > MAX_FRAME_BYTES) throw new Error("corrupt frame length");
            if (this.pending.length < 8 + length) break;
            const body = this.pending.subarray(8, 8 + length).toString("utf8");
            this.pending = this.pending.subarray(8 + length);
            frames.push({ op, payload: body.length ? JSON.parse(body) : null });
        }
        return frames;
    }
}

/**
 * Where Discord listens, in the order it is looked for: `\\?\pipe\discord-ipc-0`
 * to 9 on Windows; elsewhere the first of XDG_RUNTIME_DIR, TMPDIR, TMP, TEMP
 * and /tmp, with the Flatpak and Snap folders Discord's packages use inside it.
 */
export function discordPipePaths(platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>): string[] {
    const numbers = Array.from({ length: 10 }, (_, n) => n);
    if (platform === "win32") return numbers.map((n) => `\\\\?\\pipe\\discord-ipc-${n}`);
    const base = env.XDG_RUNTIME_DIR || env.TMPDIR || env.TMP || env.TEMP || "/tmp";
    const folders = [base, join(base, "app", "com.discordapp.Discord"), join(base, "snap.discord")].map((folder) => folder.replace(/\\/g, "/"));
    return folders.flatMap((folder) => numbers.map((n) => `${folder}/discord-ipc-${n}`));
}

/** The duplex stream a pipe gives; `node:net` sockets fit it. */
export interface PipeSocket {
    write(data: Buffer): unknown;
    on(event: "data", listener: (chunk: Buffer) => void): unknown;
    on(event: "close", listener: () => void): unknown;
    on(event: "error", listener: (error: Error) => void): unknown;
    destroy(): unknown;
}

/** Opens the first path that answers, or null when Discord is not running. */
export async function openDiscordPipe(paths: readonly string[], connect: (path: string) => Promise<PipeSocket>): Promise<PipeSocket | null> {
    for (const path of paths) {
        try {
            return await connect(path);
        } catch {
            // Not there: the next number, as Discord's own SDK does.
        }
    }
    return null;
}
