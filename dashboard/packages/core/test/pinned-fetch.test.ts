import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pinnedFetch } from "../src/pinned-fetch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isCertificateFailure, type InstanceRecord } from "../src/instance-fallback";

/** A throwaway CA and a leaf for 127.0.0.1 signed by it, made with openssl. */
function authority(dir: string, name: string): { ca: string; leaf: string; key: string; sha: string } {
    const at = (file: string): string => join(dir, `${name}-${file}`);
    const run = (...args: string[]): void => {
        execFileSync("openssl", args, { windowsHide: true, stdio: "ignore" });
    };
    run("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2",
        "-subj", `/CN=${name} test CA`, "-keyout", at("ca.key"), "-out", at("ca.crt"));
    run("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-subj", "/CN=127.0.0.1",
        "-keyout", at("leaf.key"), "-out", at("leaf.csr"));
    writeFileSync(at("ext.cnf"), "basicConstraints=CA:FALSE\nsubjectAltName=IP:127.0.0.1\n");
    run("x509", "-req", "-in", at("leaf.csr"), "-CA", at("ca.crt"), "-CAkey", at("ca.key"), "-CAcreateserial",
        "-days", "2", "-extfile", at("ext.cnf"), "-out", at("leaf.crt"));
    const ca = readFileSync(at("ca.crt"), "utf8");
    const sha = new X509Certificate(ca).fingerprint256.replaceAll(":", "").toLowerCase();
    return { ca, leaf: readFileSync(at("leaf.crt"), "utf8"), key: readFileSync(at("leaf.key"), "utf8"), sha };
}

interface Served {
    readonly origin: string;
    readonly seen: string[];
    close(): Promise<void>;
}

function serve(cert: string, key: string, ca: string): Promise<Served> {
    const seen: string[] = [];
    const server = https.createServer({ cert: `${cert}${ca}`, key }, (request, response) => {
        seen.push(`${request.method} ${request.url} ${request.headers["authorization"] ?? ""}`);
        let body = "";
        request.on("data", (chunk) => (body += chunk));
        request.on("end", () => {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ path: request.url, body }));
        });
    });
    return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const { port } = server.address() as AddressInfo;
            resolve({
                origin: `https://127.0.0.1:${port}`,
                seen,
                close: () => new Promise((done) => server.close(() => done()))
            });
        });
    });
}

const PRIMARY = "https://polaris.example.com";
let dir = "";
let own: ReturnType<typeof authority>;
let rogue: ReturnType<typeof authority>;
let real: Served;
let fake: Served;

beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "pinned-fetch-"));
    own = authority(dir, "own");
    rogue = authority(dir, "rogue");
    real = await serve(own.leaf, own.key, own.ca);
    fake = await serve(rogue.leaf, rogue.key, rogue.ca);
});

afterAll(async () => {
    await real?.close();
    await fake?.close();
    rmSync(dir, { recursive: true, force: true });
});

function record(origin: string, pins: string[]): InstanceRecord {
    return { id: "instance", publicKey: "key", addresses: [origin], localCaSha256: pins };
}

describe("pinnedFetch", () => {
    it("reaches the local address whose chain ends in the published CA, body and headers intact", async () => {
        const fetcher = pinnedFetch(PRIMARY, record(real.origin, [own.sha]), () => Promise.reject(new Error("base")));
        const response = await fetcher(`${real.origin}/api/deck/press?x=1`, {
            method: "POST",
            headers: { authorization: "Bearer t", "content-type": "application/json" },
            body: JSON.stringify({ a: 1 })
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ path: "/api/deck/press?x=1", body: "{\"a\":1}" });
        expect(real.seen.at(-1)).toBe("POST /api/deck/press?x=1 Bearer t");
    });

    it("refuses a chain from another CA before sending a single byte, as a certificate failure", async () => {
        const before = fake.seen.length;
        const fetcher = pinnedFetch(PRIMARY, record(fake.origin, [own.sha]), () => Promise.reject(new Error("base")));
        const caught = await fetcher(`${fake.origin}/api/deck/state`, { headers: { authorization: "Bearer t" } }).then(
            () => null,
            (error: unknown) => error
        );
        expect(isCertificateFailure(caught)).toBe(true);
        expect(fake.seen.length).toBe(before);
    });

    it("leaves the usual address and unpublished hosts to the system's trust", async () => {
        const calls: string[] = [];
        const base = (url: string): Promise<Response> => {
            calls.push(url);
            return Promise.resolve(new Response("ok"));
        };
        const fetcher = pinnedFetch(PRIMARY, record(real.origin, [own.sha]), base);
        await fetcher(`${PRIMARY}/api/instance`);
        await fetcher("https://elsewhere.example.net/x");
        expect(calls).toEqual([`${PRIMARY}/api/instance`, "https://elsewhere.example.net/x"]);
    });

    it("pins nothing when the usual address is plain http or no CA was published", () => {
        const base = (): Promise<Response> => Promise.resolve(new Response("ok"));
        expect(pinnedFetch("http://polaris.example.com", record(real.origin, [own.sha]), base)).toBe(base);
        expect(pinnedFetch(PRIMARY, record(real.origin, []), base)).toBe(base);
    });
});
