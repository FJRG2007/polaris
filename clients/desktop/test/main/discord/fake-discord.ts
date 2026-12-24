/**
 * A Discord on the other end of a fake pipe: it reads the frames the client
 * writes and answers them as Discord's local RPC does, from a script the test
 * sets per command.
 */

import { EventEmitter } from "node:events";
import { encodeFrame, FrameReader, OP, type PipeSocket } from "@/main/discord/ipc";

export interface SentCommand {
    cmd: string;
    args: Record<string, unknown>;
    evt?: string;
    nonce: string;
}

type Answer = { data: unknown; } | { error: { code: number; message: string; }; } | "silent";

export class FakeDiscord extends EventEmitter implements PipeSocket {
    readonly sent: SentCommand[] = [];
    handshake: { v: number; client_id: string; } | null = null;
    destroyed = false;
    private readonly reader = new FrameReader();
    /** How each command is answered; a function sees its args. Unscripted commands answer `{}`. */
    readonly script = new Map<string, Answer | ((args: Record<string, unknown>) => Answer)>();

    write(data: Buffer): boolean {
        for (const frame of this.reader.push(data)) {
            if (frame.op === OP.handshake) {
                this.handshake = frame.payload as { v: number; client_id: string; };
                this.send(OP.frame, { cmd: "DISPATCH", evt: "READY", data: { v: 1, user: { id: "1", username: "fixture-user" } } });
            } else if (frame.op === OP.frame) {
                const command = frame.payload as SentCommand;
                this.sent.push(command);
                const scripted = this.script.get(command.cmd);
                const answer = typeof scripted === "function" ? scripted(command.args) : (scripted ?? { data: {} });
                if (answer === "silent") continue;
                if ("error" in answer) this.send(OP.frame, { cmd: command.cmd, evt: "ERROR", nonce: command.nonce, data: answer.error });
                else this.send(OP.frame, { cmd: command.cmd, nonce: command.nonce, data: answer.data, ...(command.evt ? { evt: command.evt } : {}) });
            }
        }
        return true;
    }

    /** Sends one frame to the client, delivered after the current call stack as a pipe would. */
    send(op: number, payload: unknown): void {
        const bytes = encodeFrame(op as 0, payload);
        queueMicrotask(() => this.emit("data", bytes));
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        queueMicrotask(() => this.emit("close"));
    }

    commands(): string[] {
        return this.sent.map((item) => item.cmd);
    }
}
