/**
 * The connector of a tunnel-mode site, rendered and read as pure values: the install
 * command for each platform (and that it carries the config it claims to), the name
 * the edge dials, and how a handshake becomes "connected, last seen, version".
 */

import { describe, expect, it } from "vitest";
import * as connector from "@/lib/firewall/site-connector";

const KEY = Buffer.alloc(32, 7).toString("base64");
const SERVER_KEY = Buffer.alloc(32, 9).toString("base64");
const SHARE = "0190bbbb-cccc-7ddd-8eee-ffff00000009";

function input(host = "localhost", port = 3000): connector.ConnectorInput {
    return {
        shareId: SHARE,
        privateKey: KEY,
        serverPublicKey: SERVER_KEY,
        endpoint: "198.51.100.7:51820",
        origin: { host, port }
    };
}

/** The config a command writes, read back out of its base64 environment value. */
function configOf(command: string): string {
    const encoded = /WG_CONFIG=([A-Za-z0-9+/=]+)/.exec(command)?.[1] ?? "";
    return Buffer.from(encoded, "base64").toString("utf8");
}

describe("the connector's names", () => {
    it("names the container and the volume after the share, and the edge's dial after its public end", () => {
        expect(connector.connectorName(SHARE)).toBe("polaris-connector-ffff00000009");
        expect(connector.tunnelDial(SHARE)).toEqual({ host: "wg-pub-ffff00000009", port: 8080 });
    });

    it("pins the engine version it tells the origin to run", () => {
        expect(connector.CONNECTOR_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    });
});

describe("the install command", () => {
    it("writes the config for the tunnel and runs the engine from it, restarting with the machine", () => {
        const command = connector.installCommand(input(), "linux");
        expect(command).toContain("docker run --rm");
        expect(command).toContain("--restart unless-stopped");
        expect(command).toContain("-v polaris-connector-ffff00000009:/etc/polaris-tunnel");
        expect(command).toContain("--config /etc/polaris-tunnel/config");
        expect(command).toContain("chmod 0400");
        const config = configOf(command);
        expect(config).toContain(`PrivateKey = ${KEY}`);
        expect(config).toContain(`PublicKey = ${SERVER_KEY}`);
        expect(config).toContain("Endpoint = 198.51.100.7:51820");
        expect(config).toContain("PersistentKeepalive = 25");
    });

    it("reaches localhost on Linux through the host network, and through the gateway on Docker Desktop", () => {
        const linux = connector.installCommand(input("localhost", 3000), "linux");
        expect(linux).toContain("--network host");
        expect(configOf(linux)).toContain("Target = localhost:3000");
        for (const platform of ["macos", "windows"] as const) {
            const desktop = connector.installCommand(input("localhost", 3000), platform);
            expect(desktop).not.toContain("--network host");
            expect(configOf(desktop)).toContain("Target = host.docker.internal:3000");
        }
    });

    it("keeps a named or LAN origin as it is on every platform", () => {
        for (const platform of connector.CONNECTOR_PLATFORMS) {
            expect(configOf(connector.installCommand(input("192.168.1.20", 8080), platform))).toContain(
                "Target = 192.168.1.20:8080"
            );
        }
    });

    it("uses no double quote, so PowerShell hands the script over unchanged, and chains the way each shell can", () => {
        for (const platform of connector.CONNECTOR_PLATFORMS) {
            expect(connector.installCommand(input(), platform)).not.toContain('"');
        }
        const windows = connector.installCommand(input(), "windows");
        expect(windows).toContain("; if ($?) {");
        expect(windows).not.toContain("&& docker run -d");
        expect(connector.installCommand(input(), "linux")).toContain(" && docker run -d");
    });

    it("removes what it installed", () => {
        expect(connector.removeCommand(SHARE)).toBe(
            "docker rm -f polaris-connector-ffff00000009 && docker volume rm polaris-connector-ffff00000009"
        );
    });
});

describe("reading the connector's status", () => {
    const NOW = Date.parse("2026-12-21T10:00:00Z");
    const seconds = (ms: number) => Math.floor(ms / 1000);

    it("is connected while the last handshake is fresh, with when it was seen and the version", () => {
        const status = connector.judgeConnector(
            { lastHandshake: seconds(NOW) - 30, rxBytes: 10, txBytes: 20 },
            NOW
        );
        expect(status.state).toBe("connected");
        expect(status.lastSeen).toBe((seconds(NOW) - 30) * 1000);
        expect(status.version).toBe(connector.CONNECTOR_VERSION);
        expect([status.rxBytes, status.txBytes]).toEqual([10, 20]);
    });

    it("goes offline once the handshake is stale, and keeps when it was last seen", () => {
        const status = connector.judgeConnector(
            { lastHandshake: seconds(NOW) - 3600, rxBytes: 0, txBytes: 0 },
            NOW
        );
        expect(status.state).toBe("offline");
        expect(status.lastSeen).toBe((seconds(NOW) - 3600) * 1000);
    });

    it("waits for a connector that never connected, and says nothing when the end cannot be read", () => {
        expect(connector.judgeConnector({ lastHandshake: 0, rxBytes: 0, txBytes: 0 }, NOW)).toMatchObject({
            state: "waiting",
            lastSeen: null
        });
        expect(connector.judgeConnector(null, NOW)).toMatchObject({ state: "unknown", lastSeen: null });
    });
});

describe("the origin's reply through the tunnel", () => {
    it("separates a tunnel that got no answer from an application error", () => {
        expect(connector.judgeTunnelStatus(301)).toBeNull();
        expect(connector.judgeTunnelStatus(403)).toBeNull();
        expect(connector.judgeTunnelStatus(502)).toBe("tunnel:502");
        expect(connector.judgeTunnelStatus(503)).toBe("tunnel:503");
        expect(connector.judgeTunnelStatus(500)).toBe("status:500");
    });
});
