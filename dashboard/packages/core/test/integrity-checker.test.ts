import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import {
    MISSING_MANIFEST_TTL_MS,
    createIntegrityChecker,
    memoryBuilds,
    readFiles
} from "../src/integrity";

const ORIGIN = "https://polaris.example";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const STAMP = createHash("sha256").update(SHA).digest("hex").slice(0, 16);
const A = `sha256-${createHash("sha256").update("a").digest("base64")}`;
const B = `sha256-${createHash("sha256").update("b").digest("base64")}`;
const MANIFEST = {
    schema: 1,
    build: STAMP,
    prefixes: ["/_next/static/"],
    files: { "/_next/static/chunks/a.js": A }
};

function fetcher(answers: Record<string, Response | Error>) {
    return vi.fn(async (url: string) => {
        const answer = Object.entries(answers).find(([key]) => url.endsWith(key))?.[1];
        // A file the server serves right now: the bytes that hash to B, unless a test says otherwise.
        if (!answer)
            return url.endsWith(".js")
                ? new Response("b", { headers: { "content-type": "application/javascript" } })
                : new Response("", { status: 404 });
        if (answer instanceof Error) throw answer;
        return answer.clone();
    });
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

describe("shared integrity checker", () => {
    it("verifies a page that matches its build's manifest", async () => {
        const fetch = fetcher({
            "/api/version": json({ build: STAMP }),
            [`${STAMP}.json`]: json(MANIFEST)
        });
        const verdict = await createIntegrityChecker(fetch).check(ORIGIN, [
            { path: "/_next/static/chunks/a.js", digest: A }
        ]);
        expect(verdict).toEqual({ kind: "verified", build: STAMP, checked: 1 });
        // Taken from GitHub, never from the server it is checking.
        const manifestCall = fetch.mock.calls.find(([url]) => url.endsWith(`${STAMP}.json`));
        expect(manifestCall?.[0]).toMatch(/^https:\/\/raw\.githubusercontent\.com\//);
    });

    it("reports a changed file", async () => {
        const fetch = fetcher({
            "/api/version": json({ build: STAMP }),
            [`${STAMP}.json`]: json(MANIFEST)
        });
        const verdict = await createIntegrityChecker(fetch).check(ORIGIN, [
            { path: "/_next/static/chunks/a.js", digest: B }
        ]);
        expect(verdict.kind).toBe("changed");
    });

    it("cannot verify an old server without a stamp, nor a build with no manifest", async () => {
        expect(
            await createIntegrityChecker(fetcher({ "/api/version": json({ build: null }) })).check(
                ORIGIN,
                []
            )
        ).toEqual({
            kind: "unverifiable",
            reason: "no-stamp"
        });
        expect(
            await createIntegrityChecker(
                fetcher({ "/api/version": new Response("", { status: 404 }) })
            ).check(ORIGIN, [])
        ).toMatchObject({
            reason: "no-stamp"
        });
        const files = [{ path: "/_next/static/chunks/a.js", digest: A }];
        expect(
            await createIntegrityChecker(fetcher({ "/api/version": json({ build: STAMP }) })).check(
                ORIGIN,
                files
            )
        ).toEqual({
            kind: "unverifiable",
            reason: "no-manifest"
        });
    });

    it("treats a network failure as cannot verify, not as changed", async () => {
        const files = [{ path: "/_next/static/chunks/a.js", digest: B }];
        const fetch = fetcher({
            "/api/version": json({ build: STAMP }),
            [`${STAMP}.json`]: new Error("offline")
        });
        expect((await createIntegrityChecker(fetch).check(ORIGIN, files)).kind).toBe(
            "unverifiable"
        );
    });

    it("asks GitHub once per build", async () => {
        const fetch = fetcher({
            "/api/version": json({ build: STAMP }),
            [`${STAMP}.json`]: json(MANIFEST)
        });
        const files = [{ path: "/_next/static/chunks/a.js", digest: A }];
        const checker = createIntegrityChecker(fetch);
        await checker.check(ORIGIN, files);
        await checker.check(ORIGIN, files);
        expect(fetch.mock.calls.filter(([url]) => url.endsWith(`${STAMP}.json`))).toHaveLength(1);
    });

    it("asks again for a build GitHub had no manifest for, once a minute has passed (BUG-0330)", async () => {
        // The manifest appears after the server already runs the build: the
        // first answer is 404, a later one is the manifest.
        let published = false;
        const fetch = vi.fn(async (url: string) => {
            if (url.endsWith("/api/version")) return json({ build: STAMP });
            if (url.endsWith(`${STAMP}.json`))
                return published ? json(MANIFEST) : new Response("", { status: 404 });
            return new Response("", { status: 404 });
        });
        let clock = 0;
        const checker = createIntegrityChecker(fetch, memoryBuilds(), () => clock);
        const files = [{ path: "/_next/static/chunks/a.js", digest: A }];
        expect((await checker.check(ORIGIN, files)).kind).toBe("unverifiable");

        published = true;
        clock += MISSING_MANIFEST_TTL_MS - 1;
        expect((await checker.check(ORIGIN, files)).kind).toBe("unverifiable");
        clock += 1;
        expect(await checker.check(ORIGIN, files)).toEqual({
            kind: "verified",
            build: STAMP,
            checked: 1
        });
        expect(fetch.mock.calls.filter(([url]) => url.endsWith(`${STAMP}.json`))).toHaveLength(2);
    });

    it("takes only well-formed files from a page", () => {
        expect(readFiles([{ path: "/a.js", digest: A }])).toEqual([{ path: "/a.js", digest: A }]);
        expect(readFiles([{ path: "a.js", digest: A }])).toBeNull();
        expect(readFiles("x")).toBeNull();
        expect(
            readFiles(Array.from({ length: 5_000 }, () => ({ path: "/a.js", digest: A })))
        ).toBeNull();
    });
});

describe("a page judged against its own build (BUG-0039)", () => {
    const OLD = createHash("sha256").update("previous build").digest("hex").slice(0, 16);
    const UNKNOWN = createHash("sha256").update("no such build").digest("hex").slice(0, 16);
    const C = `sha256-${createHash("sha256").update("c").digest("base64")}`;
    // The previous build had a chunk the current one no longer serves.
    const OLD_MANIFEST = {
        schema: 1,
        build: OLD,
        prefixes: ["/_next/static/"],
        files: { "/_next/static/chunks/a.js": A, "/_next/static/chunks/97829.old.js": C }
    };
    const updated = () =>
        fetcher({
            "/api/version": json({ build: STAMP }),
            [`${STAMP}.json`]: json(MANIFEST),
            [`${OLD}.json`]: json(OLD_MANIFEST)
        });
    const oldChunk = { path: "/_next/static/chunks/97829.old.js", digest: C };

    it("calls a genuine page of the previous build outdated, not changed", async () => {
        const checker = createIntegrityChecker(updated());
        // Without the page's build this is the false alarm the owner saw.
        expect(await checker.check(ORIGIN, [oldChunk])).toMatchObject({
            kind: "changed",
            build: STAMP
        });
        expect(await checker.check(ORIGIN, [oldChunk], OLD)).toEqual({
            kind: "outdated",
            build: OLD,
            current: STAMP,
            checked: 1
        });
    });

    it("still warns about a changed file in the current build", async () => {
        const verdict = await createIntegrityChecker(updated()).check(
            ORIGIN,
            [{ path: "/_next/static/chunks/a.js", digest: B }],
            STAMP
        );
        expect(verdict).toEqual({
            kind: "changed",
            build: STAMP,
            paths: ["/_next/static/chunks/a.js"]
        });
    });

    it("still warns about a changed file on a page that claims an older build", async () => {
        const checker = createIntegrityChecker(updated());
        expect(await checker.check(ORIGIN, [{ ...oldChunk, digest: B }], OLD)).toEqual({
            kind: "changed",
            build: OLD,
            paths: ["/_next/static/chunks/97829.old.js"]
        });
        // A file the old build never had, under a prefix it owns whole.
        expect(
            await checker.check(
                ORIGIN,
                [oldChunk, { path: "/_next/static/chunks/extra.js", digest: A }],
                OLD
            )
        ).toMatchObject({
            kind: "changed",
            paths: ["/_next/static/chunks/extra.js"]
        });
    });

    it("judges a page naming a build with no manifest against the server's build", async () => {
        const checker = createIntegrityChecker(updated());
        expect(await checker.check(ORIGIN, [oldChunk], UNKNOWN)).toMatchObject({
            kind: "changed",
            build: STAMP
        });
        expect(
            await checker.check(ORIGIN, [{ path: "/_next/static/chunks/a.js", digest: A }], UNKNOWN)
        ).toEqual({
            kind: "verified",
            build: STAMP,
            checked: 1
        });
        // Not a stamp at all: as a page that names none.
        expect(await checker.check(ORIGIN, [oldChunk], "../../etc")).toMatchObject({
            kind: "changed",
            build: STAMP
        });
    });

    it("cannot verify when its own build's manifest cannot be fetched", async () => {
        const fetch = fetcher({
            "/api/version": json({ build: STAMP }),
            [`${STAMP}.json`]: json(MANIFEST),
            [`${OLD}.json`]: new Error("offline")
        });
        expect(await createIntegrityChecker(fetch).check(ORIGIN, [oldChunk], OLD)).toEqual({
            kind: "unverifiable",
            reason: "no-manifest"
        });
    });

    it("verifies the offline copy against its own build when the server answers no build", async () => {
        const fetch = fetcher({
            "/api/version": new Error("down"),
            [`${OLD}.json`]: json(OLD_MANIFEST)
        });
        expect(await createIntegrityChecker(fetch).check(ORIGIN, [oldChunk], OLD)).toEqual({
            kind: "verified",
            build: OLD,
            checked: 1
        });
    });
});

describe("a page handed files of two builds while an update overlaps them (BUG-0282)", () => {
    const OLD = createHash("sha256").update("build being replaced").digest("hex").slice(0, 16);
    const C = `sha256-${createHash("sha256").update("c").digest("base64")}`;
    const OLD_MANIFEST = {
        schema: 1,
        build: OLD,
        prefixes: ["/_next/static/"],
        files: { "/_next/static/chunks/a.js": A, "/_next/static/chunks/86435-old.js": C }
    };
    const oldChunk = { path: "/_next/static/chunks/86435-old.js", digest: C };
    const newChunk = { path: "/_next/static/chunks/a.js", digest: A };
    /** The edge serving both containers: `/api/version` answers each build in turn. */
    function overlapping(...builds: string[]) {
        let turn = 0;
        const manifests = fetcher({
            [`${STAMP}.json`]: json(MANIFEST),
            [`${OLD}.json`]: json(OLD_MANIFEST)
        });
        return vi.fn(async (url: string, init: RequestInit) =>
            url.endsWith("/api/version")
                ? json({ build: builds[Math.min(turn++, builds.length - 1)] })
                : manifests(url, init)
        );
    }

    it("calls a new-build page that loaded a genuine chunk of the old build outdated, not changed", async () => {
        const checker = createIntegrityChecker(overlapping(OLD, STAMP));
        // Before the update: the server ran the old build.
        expect(await checker.check(ORIGIN, [oldChunk])).toEqual({
            kind: "verified",
            build: OLD,
            checked: 1
        });
        // After it: a page of the new build, given the old container's answer, loaded the old chunk.
        expect(await checker.check(ORIGIN, [newChunk, oldChunk], STAMP)).toEqual({
            kind: "outdated",
            build: OLD,
            current: STAMP,
            checked: 2
        });
    });

    it("remembers the old build in the memory it is given, across a restart of the checker", async () => {
        const builds = memoryBuilds();
        await createIntegrityChecker(overlapping(OLD), builds).check(ORIGIN, [oldChunk]);
        const restarted = createIntegrityChecker(overlapping(STAMP), builds);
        expect(await restarted.check(ORIGIN, [newChunk, oldChunk], STAMP)).toMatchObject({
            kind: "outdated",
            build: OLD
        });
        expect(await builds.read(ORIGIN)).toEqual([STAMP, OLD]);
    });

    it("still warns when the stray file's bytes are not the old build's", async () => {
        const checker = createIntegrityChecker(overlapping(OLD, STAMP));
        await checker.check(ORIGIN, [oldChunk]);
        expect(await checker.check(ORIGIN, [newChunk, { ...oldChunk, digest: B }], STAMP)).toEqual({
            kind: "changed",
            build: STAMP,
            paths: ["/_next/static/chunks/86435-old.js"]
        });
    });

    it("still warns about a file the page's build lists with other bytes, even if another build has them", async () => {
        const both = {
            ...OLD_MANIFEST,
            files: { ...OLD_MANIFEST.files, "/_next/static/chunks/a.js": C }
        };
        const fetch = fetcher({
            "/api/version": json({ build: STAMP }),
            [`${STAMP}.json`]: json(MANIFEST),
            [`${OLD}.json`]: json(both)
        });
        const swapped = { path: "/_next/static/chunks/a.js", digest: C };
        expect(
            await createIntegrityChecker(fetch, await seeded(OLD)).check(
                ORIGIN,
                [swapped, oldChunk],
                STAMP
            )
        ).toMatchObject({
            kind: "changed",
            paths: ["/_next/static/chunks/86435-old.js", "/_next/static/chunks/a.js"]
        });
    });

    describe("a file that keeps its name from build to build (BUG-0562)", () => {
        const tracker = "/analytics.js";
        const withTracker = (
            manifest: { readonly files: Readonly<Record<string, string>> },
            digest: string
        ) => json({ ...manifest, files: { ...manifest.files, [tracker]: digest } });
        /** The server runs the new build, whose tracker is B; the old one's was A. */
        const updated = (served: string) =>
            fetcher({
                "/api/version": json({ build: STAMP }),
                [`${STAMP}.json`]: withTracker(MANIFEST, B),
                [`${OLD}.json`]: withTracker(OLD_MANIFEST, A),
                [tracker]: new Response(served, {
                    headers: { "content-type": "application/javascript" }
                })
            });

        it("calls a page of the old build that loaded the new build's file outdated, not changed", async () => {
            const checker = createIntegrityChecker(updated("b"));
            expect(
                await checker.check(ORIGIN, [oldChunk, { path: tracker, digest: B }], OLD)
            ).toMatchObject({ kind: "outdated" });
        });

        it("still warns when its bytes are no recent build's", async () => {
            const checker = createIntegrityChecker(updated("c"), await seeded(OLD));
            expect(
                await checker.check(ORIGIN, [oldChunk, { path: tracker, digest: C }], OLD)
            ).toMatchObject({ kind: "changed", paths: [tracker] });
        });
    });

    it("still warns about a build this server never answered", async () => {
        // Only the new build was ever seen: nothing vouches for the old chunk.
        const checker = createIntegrityChecker(overlapping(STAMP));
        expect(await checker.check(ORIGIN, [newChunk, oldChunk], STAMP)).toMatchObject({
            kind: "changed",
            paths: [oldChunk.path]
        });
    });

    async function seeded(...builds: string[]) {
        const memory = memoryBuilds();
        await memory.write(ORIGIN, builds);
        return memory;
    }

    describe("a fresh look before any changed verdict (BUG-0421)", () => {
        const path = "/_next/static/chunks/a.js";
        const js = (body: string) =>
            new Response(body, { headers: { "content-type": "application/javascript" } });
        const base = () => ({
            "/api/version": json({ build: STAMP }),
            [`${STAMP}.json`]: json(MANIFEST)
        });
        const files = [{ path, digest: B }];

        it("is unverifiable, never verified, when the page's bytes differ from a fresh, genuine copy", async () => {
            const fetch = fetcher({ ...base(), [path]: js("a") });
            const verdict = await createIntegrityChecker(fetch).check(ORIGIN, files);
            expect(verdict).toEqual({ kind: "unverifiable", reason: "stale-cache" });
            const call = fetch.mock.calls.find(([url]) => url.endsWith(path));
            expect((call?.[1] as RequestInit).cache).toBe("no-store");
        });

        it("is still changed when a fresh, valid file differs", async () => {
            const verdict = await createIntegrityChecker(
                fetcher({ ...base(), [path]: js("tampered") })
            ).check(ORIGIN, files);
            expect(verdict).toEqual({ kind: "changed", build: STAMP, paths: [path] });
        });

        it("is changed when the fresh copy is the page's own bytes", async () => {
            const fetch = fetcher(base());
            const verdict = await createIntegrityChecker(fetch).check(ORIGIN, files);
            expect(verdict).toEqual({ kind: "changed", build: STAMP, paths: [path] });
            expect(fetch.mock.calls.filter(([url]) => url.endsWith(path))).toHaveLength(1);
        });

        it("fetches many differing files a few at a time and stops on the first failure", async () => {
            const many = Array.from({ length: 40 }, (_, index) => ({
                path: `/_next/static/chunks/m${index}.js`,
                digest: B
            }));
            let open = 0;
            let peak = 0;
            const inner = fetcher({ ...base(), "m3.js": new Error("reset") });
            const fetch = vi.fn(async (url: string, init?: RequestInit) => {
                open++;
                peak = Math.max(peak, open);
                await new Promise((resolve) => setTimeout(resolve, 1));
                open--;
                return inner(url, init);
            });
            const verdict = await createIntegrityChecker(fetch).check(ORIGIN, many);
            expect(verdict).toEqual({ kind: "unverifiable", reason: "fetch-failed" });
            expect(peak).toBeLessThanOrEqual(6);
            expect(
                fetch.mock.calls.filter(([url]) => url.includes("/chunks/m")).length
            ).toBeLessThan(many.length);
        });

        it("is not changed when the fresh answer is HTML with a 200", async () => {
            const html = new Response("<html></html>", {
                headers: { "content-type": "text/html" }
            });
            const verdict = await createIntegrityChecker(
                fetcher({ ...base(), [path]: html })
            ).check(ORIGIN, files);
            expect(verdict).toEqual({ kind: "unverifiable", reason: "fetch-failed" });
        });

        it("is not changed when the fresh fetch fails or answers 5xx during a restart", async () => {
            expect(
                (
                    await createIntegrityChecker(
                        fetcher({ ...base(), [path]: new Error("reset") })
                    ).check(ORIGIN, files)
                ).kind
            ).toBe("unverifiable");
            const down = new Response("bad gateway", {
                status: 502,
                headers: { "content-type": "application/javascript" }
            });
            expect(
                (
                    await createIntegrityChecker(fetcher({ ...base(), [path]: down })).check(
                        ORIGIN,
                        files
                    )
                ).kind
            ).toBe("unverifiable");
        });
    });
});
