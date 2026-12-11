/**
 * The device's print loop: jobs claimed for the printers plugged in here go
 * out in order, and each is settled as what really happened - printed, not
 * sent (retry, or the backup), or cut off halfway (never resent blind).
 */

import { describe, expect, it, vi } from "vitest";
import * as tx from "@polaris-app/hospitality/src/device-print/transports";
import type { Environment } from "@polaris-app/hospitality/src/device-print/send";
import type { Pairings } from "@polaris-app/hospitality/src/device-print/pairings";
import { printRound, problemFor, type AgentDeps, type SettleOutcome } from "@polaris-app/hospitality/src/device-print/agent";

const P1 = "0196f1d2-0000-7000-8000-0000000000b1";
const P2 = "0196f1d2-0000-7000-8000-0000000000b2";
const b64 = (...values: number[]) => btoa(String.fromCharCode(...values));

function serialPort(onWrite: (chunk: Uint8Array) => void): tx.SerialPortLike {
    let open = false;
    const writable = new WritableStream<Uint8Array>({ write: onWrite });
    return {
        getInfo: () => ({ usbVendorId: 1, usbProductId: 2 }),
        open: async () => {
            open = true;
        },
        close: async () => {
            open = false;
        },
        get writable() {
            return open ? writable : null;
        }
    };
}

function deps(jobs: { id: string; printerId: string; payload: string }[], pairings: Pairings, env: Partial<Environment>) {
    const settled: [string, SettleOutcome][] = [];
    const value: AgentDeps = {
        claim: vi.fn(async () => jobs),
        settle: vi.fn(async (_holder: string, jobId: string, outcome: SettleOutcome) => {
            settled.push([jobId, outcome]);
        }),
        pairings: () => pairings,
        env: () => ({ secure: true, appleMobile: false, ...env })
    };
    return { value, settled };
}

describe("printRound", () => {
    it("sends each job in the order it was queued and settles it printed", async () => {
        const written: number[][] = [];
        const port = serialPort((chunk) => {
            written.push(Array.from(chunk));
        });
        const { value, settled } = deps(
            [
                { id: "j1", printerId: P1, payload: b64(0x1b, 0x40, 0x41) },
                { id: "j2", printerId: P1, payload: b64(0x42) }
            ],
            { [P1]: { transport: "serial", usbVendorId: 1, usbProductId: 2, baudRate: 9600 } },
            { serial: { getPorts: async () => [port], requestPort: async () => port } }
        );
        const reports = await printRound("holder-123456", value);
        expect(written).toEqual([[0x1b, 0x40, 0x41], [0x42]]);
        expect(settled).toEqual([
            ["j1", { kind: "printed" }],
            ["j2", { kind: "printed" }]
        ]);
        expect(reports.every((r) => r.ok)).toBe(true);
        expect(value.claim).toHaveBeenCalledWith("holder-123456");
    });

    it("settles a printer this browser no longer knows as not sent, so it retries or goes to the backup", async () => {
        const { value, settled } = deps([{ id: "j1", printerId: P2, payload: b64(1) }], {}, {});
        const reports = await printRound("holder-123456", value);
        expect(settled).toEqual([["j1", { kind: "not-sent", problem: "unreachable" }]]);
        expect(reports[0]).toMatchObject({ ok: false, reason: "not-paired" });
    });

    it("settles an unplugged printer as not sent and a ticket cut off halfway as unknown", async () => {
        const { value, settled } = deps(
            [
                { id: "gone", printerId: P1, payload: b64(1) },
                { id: "half", printerId: P2, payload: btoa("x".repeat(5000)) }
            ],
            {
                [P1]: { transport: "usb", vendorId: 1, productId: 2 },
                [P2]: { transport: "serial", usbVendorId: 1, usbProductId: 2, baudRate: 9600 }
            },
            {
                usb: { getDevices: async () => [], requestDevice: async () => Promise.reject(new Error("no")) },
                serial: (() => {
                    let writes = 0;
                    const port = serialPort(() => {
                        if (writes++ === 1) throw Object.assign(new Error("lost"), { name: "NetworkError" });
                    });
                    return { getPorts: async () => [port], requestPort: async () => port };
                })()
            }
        );
        const reports = await printRound("holder-123456", value);
        expect(settled).toEqual([
            ["gone", { kind: "not-sent", problem: "unreachable" }],
            ["half", { kind: "unknown" }]
        ]);
        expect(reports.map((r) => (r.ok ? "ok" : r.outcome))).toEqual(["not-sent", "unknown"]);
    });

    it("keeps going when the server does not take an answer: the job settles itself as uncertain later", async () => {
        const port = serialPort(() => undefined);
        const { value } = deps([{ id: "j1", printerId: P1, payload: b64(1) }], { [P1]: { transport: "serial", usbVendorId: 1, usbProductId: 2, baudRate: 9600 } }, { serial: { getPorts: async () => [port], requestPort: async () => port } });
        value.settle = vi.fn(async () => {
            throw new Error("offline");
        });
        await expect(printRound("holder-123456", value)).resolves.toHaveLength(1);
    });

    it("does nothing at all when no job is waiting", async () => {
        const { value } = deps([], {}, {});
        await expect(printRound("holder-123456", value)).resolves.toEqual([]);
        expect(value.settle).not.toHaveBeenCalled();
    });

    it("names a printer with no way in as not a printer, every other failure as unreachable", () => {
        expect(problemFor("no-endpoint")).toBe("not-a-printer");
        for (const reason of ["not-found", "denied", "busy", "timeout", "needs-tap", "not-paired"] as const) expect(problemFor(reason)).toBe("unreachable");
    });
});
