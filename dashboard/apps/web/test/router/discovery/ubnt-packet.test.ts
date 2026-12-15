/**
 * Discovery replies are read field by field, and anything that is not a
 * well-formed reply - our own request echoed by a broadcast, a length that
 * does not add up, a field running past the end - is dropped. The answers a
 * controller gives before sign-in tell a console from the Network application.
 */

import { describe, expect, it } from "vitest";
import { UBNT_REQUEST, parseUbntReply } from "@/lib/router/discovery/ubnt";
import { readApplicationStatus, readConsoleSystem } from "@/lib/router/discovery/controllers";
import { MAX_SWEEP, broadcastTargets, sweepTargets } from "@/lib/router/discovery/service";

const MAC = [0x02, 0x00, 0x5e, 0x10, 0x20, 0x30];
const text = (value: string) => [...new TextEncoder().encode(value)];

/** A reply built from fields, the inverse of the parser. */
function reply(
    fields: readonly [number, readonly number[]][],
    version = 1,
    command = 0
): Uint8Array {
    const body = fields.flatMap(([type, value]) => [
        type,
        value.length >> 8,
        value.length & 0xff,
        ...value
    ]);
    return Uint8Array.from([version, command, body.length >> 8, body.length & 0xff, ...body]);
}

describe("parseUbntReply", () => {
    it("reads an unadopted access point", () => {
        const device = parseUbntReply(
            reply([
                [0x02, [...MAC, 192, 168, 1, 20]],
                [0x02, [...MAC, 10, 0, 0, 7]],
                [0x03, text("BZ.fixture.v6.6.55")],
                [0x0a, [0, 0, 0x0e, 0x10]],
                [0x0b, text("fixture-ap")],
                [0x0c, text("U6L")],
                [0x15, text("U6-Lite")],
                [0x17, [1]]
            ]),
            "10.0.0.7"
        );
        expect(device).toEqual({
            mac: "02:00:5e:10:20:30",
            address: "10.0.0.7",
            addresses: ["192.168.1.20", "10.0.0.7"],
            model: "U6-Lite",
            platform: "U6L",
            hostname: "fixture-ap",
            firmware: "BZ.fixture.v6.6.55",
            factoryDefault: true,
            uptimeSeconds: 3600
        });
    });

    it("reads an adopted one from a four-byte flag, and falls back to the platform as model", () => {
        const device = parseUbntReply(
            reply([
                [0x01, MAC],
                [0x0c, text("U7PG2")],
                [0x17, [0, 0, 0, 0]]
            ]),
            "10.0.0.8"
        );
        expect(device?.factoryDefault).toBe(false);
        expect(device?.model).toBe("U7PG2");
    });

    it("says nothing about adoption when the device did not", () => {
        expect(parseUbntReply(reply([[0x01, MAC]]), "10.0.0.9")?.factoryDefault).toBeNull();
    });

    it("drops our own request, echoed back by a broadcast", () => {
        expect(parseUbntReply(UBNT_REQUEST, "10.0.0.1")).toBeNull();
    });

    it("drops a reply whose length does not add up, or whose field runs past the end", () => {
        const good = reply([[0x01, MAC]]);
        expect(parseUbntReply(good.subarray(0, good.length - 1), "10.0.0.1")).toBeNull();
        const runaway = Uint8Array.from([1, 0, 0, 6, 0x01, 0, 9, 1, 2, 3]);
        expect(parseUbntReply(runaway, "10.0.0.1")).toBeNull();
    });

    it("drops a reply with no MAC, and an unknown version", () => {
        expect(parseUbntReply(reply([[0x0b, text("x")]]), "10.0.0.1")).toBeNull();
        expect(parseUbntReply(reply([[0x01, MAC]], 3), "10.0.0.1")).toBeNull();
    });

    it("accepts a v2 reply, and strips control characters from text", () => {
        const device = parseUbntReply(
            reply(
                [
                    [0x01, MAC],
                    [0x0b, text("ap\u0000\u001b[31mred")]
                ],
                2,
                6
            ),
            "10.0.0.1"
        );
        expect(device?.hostname).toBe("ap[31mred");
    });
});

describe("controller answers", () => {
    it("reads the Network application's status", () => {
        expect(
            readApplicationStatus(
                '{"data":[],"meta":{"rc":"ok","server_version":"8.0.24","up":true}}'
            )
        ).toEqual({ version: "8.0.24" });
        expect(readApplicationStatus('{"meta":{"rc":"error"}}')).toBeNull();
        expect(readApplicationStatus("<html>")).toBeNull();
    });

    it("reads a console's system, and nothing else that answers JSON", () => {
        expect(
            readConsoleSystem('{"name":"Fixture console","hardware":{"shortname":"UDMPRO"}}')
        ).toEqual({ name: "Fixture console" });
        expect(readConsoleSystem('{"hardware":{"shortname":"UDR"}}')).toEqual({ name: "UDR" });
        expect(readConsoleSystem('{"status":"ok"}')).toBeNull();
    });
});

describe("what is searched", () => {
    it("sweeps a /24 without the network, broadcast or host addresses", () => {
        const targets = sweepTargets(["10.0.0.5/24"], ["10.0.0.5"]);
        expect(targets).toHaveLength(253);
        expect(targets).not.toContain("10.0.0.0");
        expect(targets).not.toContain("10.0.0.255");
        expect(targets).not.toContain("10.0.0.5");
    });

    it("cuts a large network to the /24 around the host, and never goes past the bound", () => {
        const wide = sweepTargets(["10.20.30.40/16"], []);
        expect(wide[0]).toBe("10.20.30.1");
        expect(wide).toHaveLength(254);
        const many = sweepTargets(["10.0.0.1/23", "10.0.4.1/23"], []);
        expect(many.length).toBe(MAX_SWEEP);
    });

    it("never sweeps a public network", () => {
        expect(sweepTargets(["11.0.0.1/24"], [])).toEqual([]);
    });

    it("sends broadcasts to each network and the limited one", () => {
        expect(broadcastTargets(["192.168.1.10/24"])).toEqual(["255.255.255.255", "192.168.1.255"]);
    });
});
