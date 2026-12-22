import { execFile } from "node:child_process";
import { createSocket } from "node:dgram";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { WAKE_SCRIPT, sendWake } from "@/lib/cast/wake";

const run = promisify(execFile);

/** A daemon with a responder that answers every exec with `code`. */
function daemon(code = 0) {
    const execRun = vi.fn(async (_id: string, _argv: string[]) => ({ code, output: "" }));
    return {
        execRun,
        client: {
            dockerRequest: async () => ({ status: 200, body: JSON.stringify([{ Id: "mdns" }]) }),
            execRun
        } as never
    };
}

describe("wake-on-lan", () => {
    it("sends a magic packet for the address it is given", async () => {
        const socket = createSocket("udp4");
        const got = new Promise<Buffer>((resolve) => socket.once("message", resolve));
        await new Promise<void>((resolve) => socket.bind(9, "127.0.0.1", resolve));
        try {
            await run(process.execPath, ["-e", WAKE_SCRIPT, "aabbccddeeff", "127.0.0.1"]);
            const packet = await got;
            expect(packet.toString("hex")).toBe("ff".repeat(6) + "aabbccddeeff".repeat(16));
        } finally {
            socket.close();
        }
    });

    it("runs on the responder with the addresses as arguments", async () => {
        const { client, execRun } = daemon();
        expect(await sendWake("AA:BB:CC:DD:EE:FF", "192.168.1.20", client)).toBe(true);
        expect(execRun).toHaveBeenCalledWith("mdns", [
            "node",
            "-e",
            WAKE_SCRIPT,
            "aabbccddeeff",
            "192.168.1.20"
        ]);
    });

    it("says it did not leave for a bad address or a failed run", async () => {
        expect(await sendWake("nope", "192.168.1.20", daemon().client)).toBe(false);
        expect(await sendWake("AA:BB:CC:DD:EE:FF", "", daemon(1).client)).toBe(false);
    });
});
