/**
 * A service on the host's network (the Matter bridge) is dialed on the gateway of
 * Polaris's own container network, read from the kernel's route table - not on
 * `host.docker.internal`, whose default bridge can be down on a machine whose
 * containers all run on their own networks.
 */

import { describe, expect, it } from "vitest";
import { gatewayFromRoutes } from "../../../places/src/lib/container-gateway";

const HEADER = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT";

describe("the gateway of this container's default route", () => {
    it("reads it as dotted IPv4 from the little-endian word the kernel writes", () => {
        const table = [
            HEADER,
            "eth0\t00000000\t010012AC\t0003\t0\t0\t0\t00000000\t0\t0\t0",
            "eth0\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0"
        ].join("\n");
        expect(gatewayFromRoutes(table)).toBe("172.18.0.1");
    });

    it("skips routes that are not the default and answers null without one", () => {
        const table = [HEADER, "eth0\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0"].join("\n");
        expect(gatewayFromRoutes(table)).toBeNull();
        expect(gatewayFromRoutes("")).toBeNull();
    });
});
