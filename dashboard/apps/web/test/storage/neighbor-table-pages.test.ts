/**
 * The host's neighbor table is read through an exec whose output the daemon
 * cuts at 16 KB. Sweeps leave an incomplete entry per silent address, so a host
 * with a few networks has far more lines than fit: the device being confirmed
 * has to be found however far down the kernel lists it.
 */

import { describe, expect, it } from "vitest";
import {
    NEIGHBOR_PAGE,
    neighborPageCommand,
    neighborPageTotal,
    readNeighborTable
} from "@/lib/storage-whereabouts/neighbors";

/** `/proc/net/arp` lines past its header: address, flags, hardware address. */
type Entry = [string, string, string];

const CUT = 16 * 1024;
const ZERO = "00:00:00:00:00:00";

/** What the awk page prints for a table, cut the way the daemon cuts it. */
function runPage(entries: Entry[], argv: string[]): string {
    const from = Number(argv[2].split("=")[1]);
    const to = Number(argv[4].split("=")[1]);
    const complete = entries.filter(([, , mac]) => mac !== ZERO);
    const lines = complete.slice(from, to).map((entry) => `${entry.join(" ")}\n`);
    return `${lines.join("")}# ${complete.length}\n`.slice(0, CUT);
}

function fakeClient(entries: Entry[]) {
    const calls: string[][] = [];
    return {
        calls,
        client: {
            dockerRequest: async () => ({ status: 200, body: JSON.stringify([{ Id: "responder" }]) }),
            execRun: async (_id: string, argv: string[]) => {
                calls.push(argv);
                return { code: 0, output: runPage(entries, argv) };
            }
        }
    };
}

/** Three swept /24s of silent addresses, then the device last. */
function crowdedTable(complete: number): Entry[] {
    const entries: Entry[] = [];
    for (const net of ["10.0.1", "10.0.2", "10.0.3"]) {
        for (let host = 1; host < 255; host++) entries.push([`${net}.${host}`, "0x0", ZERO]);
    }
    for (let i = 0; i < complete; i++) {
        const byte = (i % 256).toString(16).padStart(2, "0");
        const high = Math.floor(i / 256).toString(16).padStart(2, "0");
        entries.push([`10.1.${Math.floor(i / 256)}.${i % 256}`, "0x2", `aa:bb:cc:dd:${high}:${byte}`]);
    }
    entries.push(["10.0.9.221", "0x2", "aa:bb:cc:dd:ee:ff"]);
    return entries;
}

describe("reading the host's neighbor table", () => {
    it("finds a device listed after hundreds of incomplete entries", async () => {
        const { client } = fakeClient(crowdedTable(20));
        const table = await readNeighborTable(client as never);
        expect(table.get("10.0.9.221")).toBe("aa:bb:cc:dd:ee:ff");
        expect(table.size).toBe(21);
    });

    it("pages through more complete entries than one read can hold", async () => {
        const { client, calls } = fakeClient(crowdedTable(NEIGHBOR_PAGE * 2 + 50));
        const table = await readNeighborTable(client as never);
        expect(table.get("10.0.9.221")).toBe("aa:bb:cc:dd:ee:ff");
        expect(table.size).toBe(NEIGHBOR_PAGE * 2 + 51);
        expect(calls).toHaveLength(3);
    });

    it("keeps every page under the daemon's cut", () => {
        const longest = "255.255.255.255 0x2 ff:ff:ff:ff:ff:ff\n";
        expect(longest.length * NEIGHBOR_PAGE + "# 4294967295\n".length).toBeLessThan(CUT);
    });

    it("refuses a page that came back without its total", () => {
        expect(neighborPageTotal("10.0.1.1 0x2 aa:bb:cc:dd:ee:01\n10.0.1.2 0x2 aa:bb")).toBeNull();
        expect(neighborPageTotal("10.0.1.1 0x2 aa:bb:cc:dd:ee:01\n# 1\n")).toBe(1);
    });

    it("asks awk for one window of complete entries", () => {
        expect(neighborPageCommand(NEIGHBOR_PAGE).slice(0, 5)).toEqual([
            "awk",
            "-v",
            `from=${NEIGHBOR_PAGE}`,
            "-v",
            `to=${NEIGHBOR_PAGE * 2}`
        ]);
    });
});
