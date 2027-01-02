/**
 * Source maps, end to end at the level a build sees it: chunks posted the way
 * sentry-cli posts them, assembled, then an event's minified stack read back
 * into the file, line, function and code somebody wrote.
 */

import JSZip from "jszip";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import * as core from "@polaris/core";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ bundles: [] as any[], files: [] as any[], dataDir: "", scopes: ["deploy.manage"] }));

/** Enough of a Prisma `where` for what these queries ask. */
function matches(row: any, where: any): boolean {
    return Object.entries(where ?? {}).every(([key, want]: [string, any]) => {
        if (key === "OR") return want.some((one: any) => matches(row, one));
        if (key === "bundle") return matches(db.bundles.find((b) => b.id === row.bundleId), want);
        if (want && typeof want === "object" && "in" in want) return want.in.includes(row[key]);
        if (want && typeof want === "object" && "lt" in want) return row[key] < want.lt;
        return row[key] === want;
    });
}

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_DATA_DIR: db.dataDir }) }));
vi.mock("@polaris/db", () => ({
    prisma: {
        user: { findUnique: async () => ({ isAdmin: false }) },
        telemetryProject: {
            findMany: async ({ where }: any) =>
                [{ id: "p1", slug: "web", ownerId: "u1" }].filter((row) => where.slug.in.includes(row.slug))
        },
        telemetrySourceBundle: {
            findMany: async ({ where }: any) => db.bundles.filter((row) => matches(row, where)),
            create: async ({ data }: any) => {
                const { files, ...bundle } = data;
                db.bundles.push({ lastUsedAt: new Date(), ...bundle });
                db.files.push(
                    ...files.createMany.data.map((file: any, at: number) => ({
                        ...file,
                        id: `${bundle.id}:${at}`,
                        bundleId: bundle.id
                    }))
                );
            },
            updateMany: async () => ({ count: 0 })
        },
        telemetrySourceFile: { findMany: async ({ where }: any) => db.files.filter((row) => matches(row, where)) }
    }
}));
vi.mock("@/lib/access/grants", () => ({ grantedSubjects: async () => new Map() }));
vi.mock("@/lib/api-key-auth", () => ({
    authenticateApiKey: async (request: Request) =>
        request.headers.get("authorization") === "Bearer key" ? { userId: "u1", scopes: db.scopes } : null
}));

const sources = await import("@/lib/telemetry/source-maps");
const { handleUploadApi } = await import("@/lib/telemetry/upload-api");

/** `function t(){throw new Error("x")}t();` built from two lines of source: the
 *  map points column 0 of the built line at line 2 of `src/cart.ts`. */
const MAP = JSON.stringify({
    version: 3,
    sources: ["webpack://shop/./src/cart.ts"],
    names: ["checkout"],
    sourcesContent: ["// cart\nexport function checkout() { throw new Error(); }\ncheckout();"],
    // column 0 -> line 2, column 7, name 0; column 10 -> line 3, column 0, name 0
    mappings: "AACOA,UACPA"
});
const DEBUG_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

async function bundle(): Promise<Buffer> {
    const zip = new JSZip();
    zip.file(
        "manifest.json",
        JSON.stringify({
            files: {
                "files/app.js": {
                    type: "minified_source",
                    url: "~/static/app.js",
                    headers: { Sourcemap: "app.js.map", "debug-id": DEBUG_ID }
                },
                "files/app.js.map": {
                    type: "source_map",
                    url: "~/static/app.js.map",
                    headers: { "debug-id": DEBUG_ID }
                }
            }
        })
    );
    zip.file("files/app.js", "function t(){}");
    zip.file("files/app.js.map", MAP);
    // A real artifact bundle starts with its own magic ahead of the zip.
    return Buffer.concat([Buffer.from("SYSB\x02\x00\x00\x00"), await zip.generateAsync({ type: "nodebuffer" })]);
}

const request = (method: string, body?: BodyInit, auth = "Bearer key") =>
    new Request("https://polaris.example.com/api/telemetry/api/0/x", {
        method,
        body,
        headers: { authorization: auth }
    });

const frame = (file: string, line: number, column: number, name = "t"): core.StackFrame => ({
    file,
    function: name,
    line,
    column,
    inApp: true,
    context: null,
    pre: [],
    post: []
});

beforeAll(async () => {
    db.dataDir = await mkdtemp(join(tmpdir(), "maps-"));
});
afterAll(async () => {
    await rm(db.dataDir, { recursive: true, force: true });
});

describe("uploading as sentry-cli does", () => {
    it("refuses a missing key and a key without the scope", async () => {
        const path = ["organizations", "o", "chunk-upload"];
        expect((await handleUploadApi(request("GET", undefined, "Bearer nope"), path)).status).toBe(401);
        db.scopes = ["drive.read"];
        expect((await handleUploadApi(request("GET"), path)).status).toBe(403);
        db.scopes = ["deploy.manage"];
    });

    it("takes chunks, assembles them once, and answers a repeat without them", async () => {
        const options = await (await handleUploadApi(request("GET"), ["organizations", "o", "chunk-upload"])).json();
        expect(options.url).toBe("https://polaris.example.com/api/telemetry/api/0/organizations/o/chunk-upload/");

        const bytes = await bundle();
        const checksum = createHash("sha1").update(bytes).digest("hex");
        const assemble = async (projects = ["web"]) => {
            const body = JSON.stringify({ checksum, chunks: [checksum], projects, version: "1.0.0" });
            return handleUploadApi(request("POST", body), ["organizations", "o", "artifactbundle", "assemble"]);
        };
        expect(await (await assemble()).json()).toEqual({ state: "not_found", missingChunks: [checksum] });
        expect((await assemble(["someone-else"])).status).toBe(400);

        const form = new FormData();
        form.append("file_gzip", new Blob([new Uint8Array(gzipSync(bytes))]), checksum);
        const posted = await handleUploadApi(request("POST", form), ["organizations", "o", "chunk-upload"]);
        expect(posted.status).toBe(200);

        expect(await (await assemble()).json()).toEqual({ state: "ok", missingChunks: [] });
        expect(await (await assemble()).json()).toEqual({ state: "ok", missingChunks: [] });
        expect(db.bundles).toHaveLength(1);
        expect(db.files).toHaveLength(2);
    });

    it("rejects a chunk that is not what its name says", async () => {
        await expect(sources.saveChunk("u1", "a".repeat(40), Buffer.from("x"))).rejects.toThrow("checksum");
        await expect(sources.saveChunk("u1", "../../x", Buffer.from("x"))).rejects.toThrow("checksum");
    });
});

describe("reading a stack back", () => {
    const stack = [
        frame("https://shop.example.com/static/app.js", 1, 11, "n"),
        frame("https://shop.example.com/static/app.js?v=3", 1, 1)
    ];

    it("matches by release and address, with the code around the line", async () => {
        const read = await sources.symbolicate("p1", { release: "1.0.0", dist: null, debugIds: {}, frames: stack });
        expect(read.unmapped).toBe(false);
        expect(read.frames[1]).toMatchObject({
            file: "src/cart.ts",
            line: 2,
            column: 8,
            function: "checkout",
            context: "export function checkout() { throw new Error(); }",
            pre: ["// cart"],
            post: ["checkout();"],
            minified: { file: "https://shop.example.com/static/app.js?v=3", line: 1, column: 1 }
        });
    });

    it("opens an upload once for many stacks at once, and leaves the ones past the queue", async () => {
        const open = vi.spyOn(JSZip, "loadAsync");
        const input = { release: "1.0.0", dist: null, debugIds: {}, frames: stack };
        const read = await Promise.all(Array.from({ length: 30 }, () => sources.symbolicate("p1", input)));
        expect(open.mock.calls.length).toBeLessThanOrEqual(1);
        open.mockRestore();
        expect(read.filter((one) => one.frames[1]?.file === "src/cart.ts")).toHaveLength(20);
        expect(read[29]?.frames).toEqual(stack);
        const later = await sources.symbolicate("p1", input);
        expect(later.frames[1]?.file).toBe("src/cart.ts");
    });

    it("matches by debug id with no release at all", async () => {
        const read = await sources.symbolicate("p1", {
            release: null,
            dist: null,
            debugIds: { "/srv/out/other-name.js": DEBUG_ID },
            frames: [frame("/srv/out/other-name.js", 1, 1)]
        });
        expect(read.frames[0]?.file).toBe("src/cart.ts");
    });

    it("leaves the stack alone for another release or another project", async () => {
        for (const [project, release] of [["p1", "2.0.0"], ["p2", "1.0.0"]] as const) {
            const read = await sources.symbolicate(project, { release, dist: null, debugIds: {}, frames: stack });
            expect(read.frames).toEqual(stack);
        }
    });

    it("says when a built file has no map", async () => {
        const built = [frame("https://shop.example.com/assets/index-4f3a9c1b.js", 1, 48213)];
        const read = await sources.symbolicate("p1", { release: "9", dist: null, debugIds: {}, frames: built });
        expect(read.unmapped).toBe(true);
    });

    it("never changes what an event is grouped by", () => {
        const payload = {
            exception: { values: [{ type: "Error", value: "x", stacktrace: { frames: [] } }] },
            release: "1.0.0"
        };
        const debug = { images: [{ type: "sourcemap", code_file: "a.js", debug_id: DEBUG_ID }] };
        const without = core.readEvent(payload, new Date())!;
        const withIds = core.readEvent({ ...payload, debug_meta: debug }, new Date())!;
        expect(withIds.fingerprint).toBe(without.fingerprint);
        expect(withIds.debugIds).toEqual({ "a.js": DEBUG_ID });
    });
});

describe("the trailing slash redirect", () => {
    it("leaves the Sentry-compatible addresses alone, which no SDK would follow", async () => {
        const { readFile } = await import("node:fs/promises");
        const config = await readFile(join(import.meta.dirname, "../../next.config.mjs"), "utf8");
        expect(config).toContain('"/:path((?!api/agents/preview/|api/agents/shared/|api/telemetry/api/).+)/"');
    });
});
