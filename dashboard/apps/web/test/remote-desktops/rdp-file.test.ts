/**
 * Windows Remote Desktop files read as computers: what mstsc saves (UTF-16LE
 * with a BOM) and what other tools write (UTF-8), the address and sign-in they
 * carry, the saved password left behind, and what Polaris does not do named so
 * the screen can say so. Anything that is not such a file is refused.
 */

import { describe, expect, it } from "vitest";
import { RDP_FILE_MAX_BYTES, computerKey, decodeRdpText, parseRdpFile, splitAddress, splitUser } from "@polaris-app/remote-desktops/src/model/rdp-file";

/** A file the way mstsc saves it: UTF-16LE, BOM first, CRLF lines. */
function mstsc(lines: string[]): Uint8Array {
    return new Uint8Array(Buffer.from(`\uFEFF${lines.join("\r\n")}\r\n`, "utf16le"));
}

function utf8(lines: string[], bom = false): Uint8Array {
    return new Uint8Array(Buffer.from(`${bom ? "\uFEFF" : ""}${lines.join("\n")}\n`, "utf8"));
}

const SAVED = [
    "screen mode id:i:2",
    "use multimon:i:0",
    "full address:s:pc-042.corp.example.ts.net",
    "server port:i:3389",
    "username:s:CORP\\jdoe",
    "redirectprinters:i:1",
    "drivestoredirect:s:",
    "gatewayhostname:s:",
    "password 51:b:01000000D08C9DDF0115D1118C7A00C04FC297EB0100000000"
];

describe("reading a .rdp file", () => {
    it("reads what mstsc saves: UTF-16LE with a BOM, CRLF, DOMAIN\\user", () => {
        const entry = parseRdpFile(mstsc(SAVED), "Office PC.rdp");
        expect(entry.problem).toBeNull();
        expect(entry.draft).toMatchObject({
            name: "Office PC",
            protocol: "rdp",
            host: "pc-042.corp.example.ts.net",
            port: 3389,
            domain: "CORP",
            username: "jdoe",
            password: "",
            serverId: null
        });
        expect(entry.notCarried).toEqual([]);
    });

    it("reads UTF-8 with and without a BOM, and a port in the address over `server port`", () => {
        const lines = ["full address:s:10.0.0.5:3390", "server port:i:3389", "username:s:jdoe@corp.example", "domain:s:IGNORED"];
        for (const bytes of [utf8(lines), utf8(lines, true)]) {
            const entry = parseRdpFile(bytes, "c:\\Users\\me\\Desktop\\Lab.RDP");
            expect(entry.problem).toBeNull();
            expect(entry.draft).toMatchObject({ name: "Lab", host: "10.0.0.5", port: 3390, username: "jdoe@corp.example", domain: "IGNORED" });
        }
    });

    it("falls back to `server port`, then the protocol's own", () => {
        expect(parseRdpFile(utf8(["full address:s:pc.office.lan", "server port:i:3391"]), "a.rdp").draft?.port).toBe(3391);
        expect(parseRdpFile(utf8(["full address:s:pc.office.lan"]), "a.rdp").draft?.port).toBe(3389);
    });

    it("takes an IPv6 address in brackets, and refuses this machine's own", () => {
        const remote = parseRdpFile(utf8(["full address:s:[2001:db8::1]:3390"]), "v6.rdp");
        expect(remote.problem).toBeNull();
        expect(remote.draft).toMatchObject({ host: "[2001:db8::1]", port: 3390 });
        expect(parseRdpFile(utf8(["full address:s:[::1]:3390"]), "self.rdp").problem).toBe("hostLocal");
        expect(parseRdpFile(utf8(["full address:s:127.0.0.1"]), "self.rdp").problem).toBe("hostLocal");
    });

    it("says when the address is missing or the port is not one", () => {
        expect(parseRdpFile(utf8(["username:s:jdoe"]), "x.rdp")).toMatchObject({ draft: null, problem: "addressMissing" });
        expect(parseRdpFile(utf8(["full address:s:pc.lan:99999"]), "x.rdp").problem).toBe("portInvalid");
    });

    it("never carries the saved password, only notes that there was one", () => {
        const entry = parseRdpFile(mstsc(SAVED), "Office PC.rdp");
        expect(entry.hadPassword).toBe(true);
        expect(entry.draft?.password).toBe("");
        expect(JSON.stringify(entry)).not.toContain("D08C9DDF");
    });

    it("names what the file asked for that Polaris does not do", () => {
        const entry = parseRdpFile(
            utf8([
                "full address:s:app01.corp.lan",
                "gatewayhostname:s:rdg.corp.example",
                "gatewayusagemethod:i:1",
                "remoteapplicationmode:i:1",
                "remoteapplicationprogram:s:||excel",
                "alternate shell:s:C:\\tools\\start.exe",
                "drivestoredirect:s:*",
                "usbdevicestoredirect:s:*"
            ]),
            "app.rdp"
        );
        expect(entry.problem).toBeNull();
        expect(entry.notCarried).toEqual(["gateway", "remoteApp", "startProgram", "drives", "devices"]);
        // A gateway left in the file but switched off is not one.
        expect(parseRdpFile(utf8(["full address:s:pc.lan", "gatewayhostname:s:rdg.corp.example", "gatewayusagemethod:i:0"]), "a.rdp").notCarried).toEqual([]);
    });

    it("refuses a file too large, a binary and a text that is not a connection", () => {
        expect(parseRdpFile(new Uint8Array(RDP_FILE_MAX_BYTES + 1).fill(0x41), "big.rdp").problem).toBe("fileTooLarge");
        expect(parseRdpFile(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]), "x.rdp").problem).toBe("notRdp");
        expect(parseRdpFile(new Uint8Array([0xc3, 0x28, 0xa0, 0xa1]), "x.rdp").problem).toBe("notRdp");
        expect(parseRdpFile(utf8(["hello", "world"]), "notes.rdp").problem).toBe("notRdp");
        expect(decodeRdpText(new Uint8Array(Buffer.from("full address:s:a\u0000b", "utf8")))).toBeNull();
    });

    it("names a computer after its address when the file name is empty", () => {
        expect(parseRdpFile(utf8(["full address:s:pc.office.lan"]), ".rdp").draft?.name).toBe("pc.office.lan");
    });
});

describe("the pieces", () => {
    it("splits an address", () => {
        expect(splitAddress("pc.lan")).toEqual({ host: "pc.lan", port: "" });
        expect(splitAddress("pc.lan:3390")).toEqual({ host: "pc.lan", port: "3390" });
        expect(splitAddress("[fd7a:115c:a1e0::1]")).toEqual({ host: "[fd7a:115c:a1e0::1]", port: "" });
        expect(splitAddress("fd7a:115c:a1e0::1")).toEqual({ host: "[fd7a:115c:a1e0::1]", port: "" });
    });

    it("splits a user, and a local account has no domain", () => {
        expect(splitUser("CORP\\jdoe", "")).toEqual({ username: "jdoe", domain: "CORP" });
        expect(splitUser(".\\admin", "CORP")).toEqual({ username: "admin", domain: "" });
        expect(splitUser("jdoe", "CORP")).toEqual({ username: "jdoe", domain: "CORP" });
    });

    it("keys a computer by address, port and user, case aside", () => {
        expect(computerKey({ host: "PC.lan", port: "3389", username: "JDoe" })).toBe(computerKey({ host: "pc.lan", port: 3389, username: "jdoe" }));
        expect(computerKey({ host: "pc.lan", port: 3389, username: "a" })).not.toBe(computerKey({ host: "pc.lan", port: 3390, username: "a" }));
    });
});
