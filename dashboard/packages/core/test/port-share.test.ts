import { describe, expect, it } from "vitest";
import {
    parseExpiry,
    renderShareLocalConfig,
    renderSharePublicConfig,
    shareCreateSchema,
    shareNameSchema
} from "../src/port-share";

const KEY_A = Buffer.alloc(32, 1).toString("base64");
const KEY_B = Buffer.alloc(32, 2).toString("base64");

describe("port share rules", () => {
    it("takes one lowercase DNS label and refuses reserved names", () => {
        expect(shareNameSchema.parse(" My-App ")).toBe("my-app");
        for (const bad of ["ab", "-app", "app-", "a--b", "www", "polaris", "a.b", "x".repeat(41)])
            expect(shareNameSchema.safeParse(bad).success).toBe(false);
    });

    it("reads expiries in minutes, hours and days", () => {
        expect(parseExpiry("30m")).toBe(1800);
        expect(parseExpiry("2h")).toBe(7200);
        expect(parseExpiry("7d")).toBe(604800);
        expect(Number.isNaN(parseExpiry("2y"))).toBe(true);
    });

    it("never opens public HTTP nobody confirmed", () => {
        const base = { port: 3000, publicKey: KEY_A };
        expect(shareCreateSchema.safeParse(base).success).toBe(false);
        expect(shareCreateSchema.safeParse({ ...base, confirmPublic: true }).success).toBe(true);
        expect(shareCreateSchema.safeParse({ ...base, access: "password" }).success).toBe(false);
        expect(
            shareCreateSchema.safeParse({ ...base, access: "password", password: "fixture-pass" }).success
        ).toBe(true);
        expect(shareCreateSchema.safeParse({ ...base, protocol: "tcp", access: "org" }).success).toBe(false);
        expect(shareCreateSchema.safeParse({ ...base, protocol: "udp" }).success).toBe(true);
    });

    it("renders the two ends so they reach each other", () => {
        const local = renderShareLocalConfig({
            privateKey: KEY_A,
            serverPublicKey: KEY_B,
            endpoint: "203.0.113.10:51820",
            protocol: "tcp",
            localPort: 25565
        });
        expect(local).toContain("Endpoint = 203.0.113.10:51820");
        expect(local).toContain("Target = 127.0.0.1:25565");
        const pub = renderSharePublicConfig({
            privateKey: KEY_B,
            peerPublicKey: KEY_A,
            listenPort: 51820,
            protocol: "udp",
            bindPort: 41000
        });
        expect(pub).toContain("[UDPProxyTunnel]");
        expect(pub).toContain("BindAddress = 0.0.0.0:41000");
        expect(pub).toContain("ListenPort = 51820");
    });

    it("refuses a value that could start another line", () => {
        expect(() =>
            renderShareLocalConfig({
                privateKey: KEY_A,
                serverPublicKey: KEY_B,
                endpoint: "host:1\n[Peer]",
                protocol: "http",
                localPort: 80
            })
        ).toThrow();
        expect(() =>
            renderShareLocalConfig({
                privateKey: "not-a-key",
                serverPublicKey: KEY_B,
                endpoint: "host:1",
                protocol: "http",
                localPort: 80
            })
        ).toThrow();
    });
});
