/**
 * RDP TLS interop: an old Windows computer that only speaks TLS 1.0 is reached
 * by one retry on a permissive profile, a handshake failure is read from either
 * TLS library's wording without inventing an alert, and the screen names that
 * failure as its own (security settings), not as remote desktop being off.
 */

import net from "node:net";
import tls from "node:tls";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as rdcp from "../../rdcleanpath.mjs";
import { rdpFailure } from "../../../remote-desktops/src/screens/engines";

async function listen(server: net.Server): Promise<number> {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return (server.address() as net.AddressInfo).port;
}

describe("TLS interop with an old RDP computer", () => {
    const fixtures = join(import.meta.dirname, "fixtures");
    const cert = readFileSync(join(fixtures, "test-computer.crt"));
    const key = readFileSync(join(fixtures, "test-computer.key"));
    const confirm = Buffer.from("030000130ed000001234000200080001000000", "hex");

    /** A computer whose TLS is TLS 1.0 only, as an old Windows' is. */
    function oldComputer() {
        return net.createServer((raw) => {
            raw.once("data", () => {
                raw.write(confirm);
                const secure = new tls.TLSSocket(raw, {
                    isServer: true,
                    cert,
                    key,
                    minVersion: "TLSv1",
                    maxVersion: "TLSv1",
                    ciphers: "ALL:@SECLEVEL=0"
                });
                secure.on("error", () => raw.destroy());
                secure.on("data", (data) => secure.write(data));
            });
        });
    }

    it("reads TLS alerts from either library's wording, and none from a timeout", () => {
        expect(
            rdcp.handshakeAlert({ code: "ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE", message: "..." })
        ).toBe(40);
        expect(
            rdcp.handshakeAlert({
                message:
                    "error:10000410:SSL routines:OPENSSL_internal:SSLV3_ALERT_HANDSHAKE_FAILURE"
            })
        ).toBe(40);
        expect(rdcp.handshakeAlert({ code: "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION" })).toBe(70);
        expect(rdcp.handshakeAlert({ code: "ERR_SSL_TLSV1_ALERT_INSUFFICIENT_SECURITY" })).toBe(71);
        expect(rdcp.handshakeAlert({ code: "ECONNRESET" })).toBe(40);
        expect(rdcp.handshakeAlert(new Error("TLS handshake timed out"))).toBeUndefined();
        expect(rdcp.handshakeAlert(new Error("no X.224 answer"))).toBeUndefined();
    });

    it("builds a permissive profile this TLS library accepts", () => {
        const options = rdcp.legacyTlsOptions();
        expect(options.minVersion).toBe("TLSv1");
        expect(() => tls.createSecureContext(options)).not.toThrow();
    });

    it("fails the default profile against a TLS 1.0 computer, and the retry gets in on a second connection", async () => {
        const port = await listen(oldComputer());
        const x224 = Buffer.from("030000130ee000000000000100080003000000", "hex");
        const dial = () =>
            new Promise<net.Socket>((resolve) => {
                const s = net.connect(port, "127.0.0.1", () => resolve(s));
            });

        const strict = await dial();
        await expect(rdcp.rdpHandshake(strict, x224)).rejects.toSatisfy(
            (error) => rdcp.handshakeAlert(error) !== undefined
        );
        strict.destroy();

        const result = await rdcp.rdpHandshakeRetrying(await dial(), x224, dial);
        expect(result.secure.getProtocol()).toBe("TLSv1");
        expect(result.x224.equals(confirm)).toBe(true);
        result.secure.destroy();
    });

    it("retries once at most, then reports the first failure", async () => {
        const port = await listen(
            net.createServer((raw) =>
                raw.once("data", () => {
                    raw.write(confirm);
                    setTimeout(() => raw.destroy(), 20);
                })
            )
        );
        let dials = 0;
        const dial = () =>
            new Promise<net.Socket>((resolve) => {
                dials++;
                const s = net.connect(port, "127.0.0.1", () => resolve(s));
            });
        const socket = await dial();
        // A computer that hangs up when TLS starts fails both tries.
        await expect(
            rdcp.rdpHandshakeRetrying(socket, Buffer.from([3, 0, 0, 4]), dial)
        ).rejects.toBeTruthy();
        expect(dials).toBe(2);
    });

    it("reads the security the computer chose from its X.224 confirm", () => {
        expect(rdcp.negotiationOf(confirm)).toEqual({ protocol: 1 });
        expect(
            rdcp.negotiationOf(Buffer.from("030000130ed000001234000300080002000000", "hex"))
        ).toEqual({ failure: 2 });
        // A confirm with no negotiation at all: standard RDP security only.
        expect(rdcp.negotiationOf(Buffer.from("0300000b06d00000123400", "hex"))).toEqual({
            protocol: 0
        });
    });

    it("stops at a computer that refuses TLS, without trying it or retrying", async () => {
        const refusal = Buffer.from("030000130ed000001234000300080002000000", "hex");
        let hellos = 0;
        const port = await listen(
            net.createServer((raw) => {
                raw.once("data", () => {
                    raw.write(refusal);
                    raw.on("data", () => hellos++);
                });
            })
        );
        let dials = 0;
        const dial = () =>
            new Promise<net.Socket>((resolve) => {
                dials++;
                const s = net.connect(port, "127.0.0.1", () => resolve(s));
            });
        const error = await rdcp
            .rdpHandshakeRetrying(await dial(), Buffer.from([3, 0, 0, 4]), dial)
            .catch((e: unknown) => e);
        expect(rdcp.handshakeAlert(error)).toBeUndefined();
        expect(rdcp.handshakeStatus(error)).toBe(501);
        expect(dials).toBe(1);
        expect(hellos).toBe(0);
    });

    it("gives every handshake failure a status or an alert, never neither", () => {
        expect(rdcp.handshakeStatus(new Error("TLS handshake timed out"))).toBe(504);
        expect(rdcp.handshakeStatus(new Error("no X.224 answer"))).toBe(504);
        expect(rdcp.handshakeStatus(new Error("not a TPKT"))).toBe(504);
        expect(rdcp.handshakeStatus({ code: "ECONNRESET" })).toBeUndefined();
    });
});

describe("what a failed RDP connection means to the person", () => {
    const rdcleanpath = (details: object) => ({ kind: () => 4, rdcleanpathDetails: () => details });
    it("names a TLS alert its own failure, separate from unreachable and refused", () => {
        expect(rdpFailure(rdcleanpath({ tlsAlertCode: 40 }))).toBe("tls");
        expect(rdpFailure(rdcleanpath({ tlsAlertCode: 70 }))).toBe("tls");
        // Something answered and refused the port, or the name never resolved: not a PC that is off.
        expect(rdpFailure(rdcleanpath({ wsaErrorCode: 10061 }))).toBe("closed");
        expect(rdpFailure(rdcleanpath({ wsaErrorCode: 11001 }))).toBe("notFound");
        expect(rdpFailure(rdcleanpath({ wsaErrorCode: 10060 }))).toBe("unreachable");
        expect(rdpFailure(rdcleanpath({ httpStatusCode: 403 }))).toBe("expired");
        expect(rdpFailure(rdcleanpath({}))).toBe("unreachable");
        // Reached, then the handshake failed: never read as the computer being off.
        expect(rdpFailure(rdcleanpath({ httpStatusCode: 501 }))).toBe("securityLayer");
        expect(rdpFailure(rdcleanpath({ httpStatusCode: 504 }))).toBe("stalled");
        expect(rdpFailure({ kind: () => 1 })).toBe("refused");
    });
});
