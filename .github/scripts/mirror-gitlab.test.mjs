/**
 * The releases, tracker and project halves of the mirror, over HTTP against a
 * small stand-in for the two APIs, and what the image half chooses to copy.
 */

import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { GitLab, packageFileName } from "./mirror-gitlab.mjs";
import { mirrorTracker, nextPage } from "./mirror-tracker.mjs";
import { daysLeft, prepareProject } from "./mirror-project.mjs";
import { mirrorReleases, planDeletions } from "./mirror-releases.mjs";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { PACKAGES, isArtifact, isMissing, pruneSignatures, selectTags, signedDigests, storeArtifact } from "./mirror-images.mjs";

const PROJECT = "example/polaris";
const TOKEN = "fixture-token";
const quiet = () => {};

/** GitHub on /gh and GitLab on /api/v4, holding what the test gives them. */
async function servers(t) {
    const state = { github: [], bytes: {}, tracker: {}, releases: new Map(), packages: [], files: [], uploads: [], project: { visibility: "public" }, expires: null, fail: 0 };
    let ids = 1;
    const server = createServer(async (req, res) => {
        const url = new URL(req.url, "http://local");
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const answer = (value, status = 200, headers = {}) => {
            res.writeHead(status, headers);
            res.end(Buffer.isBuffer(value) || typeof value === "string" ? value : JSON.stringify(value));
        };
        if (state.fail > 0) return void ((state.fail -= 1), answer("busy", 503));
        const page = Number(url.searchParams.get("page") ?? 1);
        const paged = (items) => answer(items.slice((page - 1) * 100, page * 100));

        if (url.pathname.startsWith("/dl/")) return answer(state.bytes[decodeURIComponent(url.pathname.slice(4))] ?? "", 200);
        if (url.pathname === "/gh/repos/o/r/releases") return paged(state.github);
        if (url.pathname.startsWith("/gh/repos/o/r/")) return paged(state.tracker[url.pathname.slice(14)] ?? []);

        const base = `/api/v4/projects/${encodeURIComponent(PROJECT)}`;
        if (req.headers["private-token"] !== TOKEN && req.method !== "GET") return answer("no", 401);
        if (url.pathname === "/api/v4/user") return answer({ username: "mirror-bot" });
        if (url.pathname === "/api/v4/personal_access_tokens/self") return answer({ expires_at: state.expires });
        assert.ok(url.pathname.startsWith(base), url.pathname);
        const path = url.pathname.slice(base.length);
        if (path === "") {
            if (req.method === "PUT") Object.assign(state.project, JSON.parse(body));
            return answer(state.project);
        }
        const generic = /^\/packages\/generic\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(path)?.slice(1).map(decodeURIComponent);
        if (generic) {
            const [name, version, file] = generic;
            let entry = state.packages.find((item) => item.name === name && item.version === version);
            if (req.method === "PUT") {
                if (!entry) state.packages.push((entry = { id: ids++, name, version }));
                state.files.push({ id: ids++, package: entry.id, file_name: file, body });
                state.uploads.push(`${version}/${file}`);
                return answer({}, 201);
            }
            const file_ = state.files.filter((item) => item.package === entry?.id && item.file_name === file).at(-1);
            return file_ ? answer(file_.body) : answer("{}", 404);
        }
        if (path === "/packages") return paged(state.packages.filter((item) => item.name.includes(url.searchParams.get("package_name"))));
        const files = /^\/packages\/(\d+)\/package_files(?:\/(\d+))?$/.exec(path);
        if (files && req.method === "GET") return paged(state.files.filter((item) => item.package === Number(files[1])));
        if (files) return void ((state.files = state.files.filter((item) => item.id !== Number(files[2]))), res.writeHead(204).end());
        const single = /^\/packages\/(\d+)$/.exec(path);
        if (single) return void ((state.packages = state.packages.filter((item) => item.id !== Number(single[1]))), res.writeHead(204).end());
        if (path === "/releases" && req.method === "GET") return paged([...state.releases.values()]);
        if (path === "/releases") return void (state.releases.set(JSON.parse(body).tag_name, JSON.parse(body)), answer({ ok: true }, 201));
        const tag = decodeURIComponent(path.slice("/releases/".length));
        // GitLab's own answer for a release it does not have.
        if (req.method === "DELETE") return state.releases.delete(tag) ? answer({ ok: true }) : answer({ message: "403 Forbidden" }, 403);
        state.releases.set(tag, { ...state.releases.get(tag), ...JSON.parse(body) });
        return answer({ ok: true });
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    t.after(() => (server.closeAllConnections(), server.close()));
    const host = `http://127.0.0.1:${server.address().port}`;
    const gitlab = new GitLab({ host, project: PROJECT, token: TOKEN, wait: 1 });
    const release = (tag, assets = {}, extra = {}) => ({
        tag_name: tag,
        name: tag,
        body: `notes of ${tag}`,
        published_at: "2026-12-01T00:00:00Z",
        assets: Object.entries(assets).map(([name, text]) => {
            state.bytes[`${tag}/${name}`] = text;
            return {
                name,
                size: Buffer.byteLength(text),
                updated_at: "2026-12-01T00:00:00Z",
                digest: `sha256:${createHash("sha256").update(text).digest("hex")}`,
                browser_download_url: `${host}/dl/${encodeURIComponent(`${tag}/${name}`)}`
            };
        }),
        ...extra
    });
    const releases = () => mirrorReleases({ gitlab, repo: "o/r", token: "gh", api: `${host}/gh`, log: quiet });
    const tracker = (day) => mirrorTracker({ gitlab, repo: "o/r", token: "gh", api: `${host}/gh`, today: new Date(day), log: quiet });
    return { state, gitlab, release, releases, tracker };
}

const stored = (state) => state.files.map((file) => `${state.packages.find((item) => item.id === file.package)?.version}/${file.file_name}`).sort();

test("a release arrives with its notes and files, and is not sent twice", async (t) => {
    const s = await servers(t);
    s.state.github = [s.release("cli-v1", { "a.tgz": "aaa", "b.txt": "bb" }), s.release("draft", {}, { draft: true })];
    s.state.fail = 2;
    assert.deepEqual((await s.releases()).changed, ["cli-v1"]);
    assert.deepEqual(stored(s.state), ["cli-v1/a.tgz", "cli-v1/b.txt", "cli-v1/release.json"]);
    assert.match(s.state.releases.get("cli-v1").description, /notes of cli-v1[^]+\[a\.tgz\]\(http/);
    s.state.uploads.length = 0;
    assert.deepEqual((await s.releases()).changed, []);
    assert.deepEqual(s.state.uploads, []);
});

test("a rolling release sends only the file that changed and keeps one copy of it", async (t) => {
    const s = await servers(t);
    s.state.github = [s.release("app-catalog", { "catalog.json": "one", "big.bin": "same", "old.txt": "x" })];
    await s.releases();
    s.state.uploads.length = 0;
    s.state.github = [s.release("app-catalog", { "catalog.json": "two", "big.bin": "same" })];
    await s.releases();
    assert.deepEqual(s.state.uploads, ["app-catalog/catalog.json", "app-catalog/release.json"]);
    assert.deepEqual(stored(s.state), ["app-catalog/big.bin", "app-catalog/catalog.json", "app-catalog/release.json"]);
    assert.equal(await s.gitlab.text("releases", "app-catalog", "catalog.json"), "two");
});

test("bytes that are not the ones GitHub lists are refused, and the rest still goes", async (t) => {
    const s = await servers(t);
    s.state.github = [s.release("bad", { "a.bin": "good" }), s.release("fine", { "b.bin": "ok" })];
    s.state.bytes["bad/a.bin"] = "evil";
    await assert.rejects(s.releases(), /bad: a\.bin did not arrive as GitHub lists it/);
    assert.deepEqual([...s.state.releases.keys()], ["fine"]);
    s.state.bytes["bad/a.bin"] = "good";
    assert.deepEqual((await s.releases()).changed, ["bad"]);
});

test("a release pruned on GitHub goes, and a list that came back empty deletes nothing", async (t) => {
    const s = await servers(t);
    s.state.github = [s.release("v1", { a: "1" }), s.release("v2", { a: "2" })];
    await s.releases();
    s.state.github = s.state.github.slice(1);
    assert.deepEqual((await s.releases()).gone, ["v1"]);
    assert.deepEqual([...s.state.releases.keys()], ["v2"]);
    assert.deepEqual(s.state.packages.map((item) => item.version), ["v2"]);
    s.state.github = [];
    await assert.rejects(s.releases(), /the mirror keeps its own/);
    assert.deepEqual([...s.state.releases.keys()], ["v2"]);
});

test("a release GitLab already dropped with its tag still has its files cleared", async (t) => {
    const s = await servers(t);
    s.state.github = [s.release("v1", { a: "1" }), s.release("v2", { a: "2" })];
    await s.releases();
    s.state.github = s.state.github.slice(1);
    s.state.releases.delete("v1");
    assert.deepEqual((await s.releases()).gone, ["v1"]);
    assert.deepEqual(s.state.packages.map((item) => item.version), ["v2"]);
});

test("most of the releases going at once is not a clean-up", () => {
    const many = Array.from({ length: 40 }, (_, i) => `v${i}`);
    assert.throws(() => planDeletions(new Set(many.slice(0, 5)), many), /35 of the mirror's 40/);
    assert.equal(planDeletions(new Set(many.slice(20)), many).length, 20);
});

test("the tracker is exported whole, a week is kept, and a collapsed one replaces nothing", async (t) => {
    const s = await servers(t);
    s.state.tracker = { issues: [{ number: 1 }, { number: 2 }, { number: 3 }], pulls: [{ number: 2 }], labels: [{ name: "bug" }] };
    for (let day = 1; day <= 9; day++) await s.tracker(`2026-12-0${day}T04:00:00Z`);
    const versions = s.state.packages.map((item) => item.version);
    assert.equal(versions.length, 7);
    assert.equal(versions.at(-1), "2026-12-09");
    const issues = s.state.files.filter((item) => item.file_name === "issues.jsonl.gz").at(-1);
    assert.equal(gunzipSync(issues.body).toString(), '{"number":1}\n{"number":2}\n{"number":3}\n');
    s.state.tracker = {};
    await assert.rejects(s.tracker("2026-12-10T04:00:00Z"), /GitHub lists 0 issues, down from 3/);
    assert.equal(s.state.packages.length, 7);
    assert.equal(nextPage('<https://x/a?page=2>; rel="next", <https://x/a?page=9>; rel="last"'), "https://x/a?page=2");
    assert.equal(nextPage('<https://x/a?page=1>; rel="prev"'), null);
});

test("a tracker export that was cut short is tried again the same day, and one that arrived is not", async (t) => {
    const s = await servers(t);
    s.state.tracker = { issues: [{ number: 1 }, { number: 2 }], pulls: [{ number: 2 }] };
    await s.gitlab.uploadText("tracker", "2026-12-01", "issues.jsonl.gz", "partial");
    await s.tracker("2026-12-01T04:00:00Z");
    const issues = s.state.files.filter((item) => item.file_name === "issues.jsonl.gz");
    assert.equal(issues.length, 1);
    assert.equal(gunzipSync(issues[0].body).toString(), '{"number":1}\n{"number":2}\n');
    assert.equal(s.state.files.length, 7);
    s.state.uploads.length = 0;
    s.state.tracker = {};
    assert.equal((await s.tracker("2026-12-01T09:00:00Z")).issues, 2);
    assert.deepEqual(s.state.uploads, []);
});

test("cut-short tracker exports neither lift the guard nor push out whole ones", async (t) => {
    const s = await servers(t);
    const full = { issues: [{ number: 1 }, { number: 2 }, { number: 3 }], pulls: [{ number: 2 }] };
    s.state.tracker = full;
    for (let day = 1; day <= 7; day++) await s.tracker(`2026-12-0${day}T04:00:00Z`);
    for (const day of ["08", "09"]) await s.gitlab.uploadText("tracker", `2026-12-${day}`, "issues.jsonl.gz", "partial");
    s.state.tracker = {};
    await assert.rejects(s.tracker("2026-12-10T04:00:00Z"), /GitHub lists 0 issues, down from 3/);
    s.state.tracker = full;
    await s.tracker("2026-12-10T04:00:00Z");
    assert.deepEqual(
        s.state.packages.map((item) => item.version).sort(),
        ["02", "03", "04", "05", "06", "07", "10"].map((day) => `2026-12-${day}`)
    );
});

// The shapes GHCR answers: `latest` is an index around the build cosign signed.
test("what GitLab's registry refuses is told apart from an image, and a signature is matched to the build inside", () => {
    const empty = { mediaType: "application/vnd.oci.empty.v1+json" };
    const build = `sha256:${"b".repeat(64)}`;
    const latest = { manifests: [{ digest: build, platform: { architecture: "amd64", os: "linux" } }] };
    assert.equal(isArtifact(latest), false);
    assert.equal(isArtifact({ config: { mediaType: "application/vnd.oci.image.config.v1+json" }, layers: [] }), false);
    assert.equal(isArtifact({ artifactType: "application/vnd.polaris.app-bundle.v1+zip", config: empty }), true);
    assert.equal(isArtifact({ config: empty }), true);
    assert.equal(isArtifact({ manifests: [{ digest: build, artifactType: "application/vnd.dev.sigstore.bundle.v0.3+json" }] }), true);
    const signature = build.replace(":", "-");
    assert.deepEqual(selectTags([signature], signedDigests(`sha256:${"a".repeat(64)}`, latest)), [signature]);
});

test("an app bundle is stored whole with its manifest last, and a new one replaces it", async (t) => {
    const s = await servers(t);
    const dir = mkdtempSync(join(tmpdir(), "polaris-bundle-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const store = (blob, manifest, digest = `sha256:${createHash("sha256").update(manifest).digest("hex")}`) => {
        for (const file of readdirSync(dir)) rmSync(join(dir, file));
        writeFileSync(join(dir, blob), blob);
        writeFileSync(join(dir, "manifest.json"), manifest);
        writeFileSync(join(dir, "version"), "1.1");
        return storeArtifact({ gitlab: s.gitlab, name: "polaris-dashboard", tag: "latest-app-home", digest, dir });
    };
    await store("aaaa", '{"v":1}');
    assert.equal(s.state.uploads.at(-1), "latest-app-home/manifest.json");
    await store("bbbb", '{"v":2}');
    assert.deepEqual(stored(s.state), ["latest-app-home/bbbb", "latest-app-home/manifest.json", "latest-app-home/version"]);
    assert.equal(await s.gitlab.text("polaris-dashboard", "latest-app-home", "manifest.json"), '{"v":2}');
    await assert.rejects(store("cccc", '{"v":3}', "sha256:0"), /stored as/);
});

test("a signature goes once nothing on the mirror names its build, and not before", async (t) => {
    const s = await servers(t);
    const name = "polaris-dashboard";
    const digest = (letter) => `sha256:${letter.repeat(64)}`;
    const signature = (letter) => `sha256-${letter.repeat(64)}`;
    const bundle = '{"config":{}}';
    const bundled = `sha256-${createHash("sha256").update(bundle).digest("hex")}`;
    for (const tag of [signature("a"), signature("b"), signature("c"), bundled]) await s.gitlab.uploadText(name, tag, "manifest.json", "{}");
    await s.gitlab.uploadText(name, "latest-app-gone", "manifest.json", bundle);
    const prune = (keptDigests) => pruneSignatures({ gitlab: s.gitlab, name, digests: [digest("a")], resolved: new Set(["latest"]), keptDigests, log: quiet });
    await assert.rejects(prune(async () => Promise.reject(new Error("registry away"))), /registry away/);
    assert.equal(s.state.packages.length, 5);
    assert.deepEqual(await prune(async () => [digest("b")]), [signature("c")]);
    assert.deepEqual(s.state.packages.map((item) => item.version), [signature("a"), signature("b"), bundled, "latest-app-gone"]);
    assert.deepEqual(await prune(async () => [digest("b")]), []);
});

test("only the registry's own answer means a tag is missing, never digits in its name", () => {
    const tag = `sha256-${"404".repeat(21)}a`;
    const reading = `reading manifest ${tag} in ghcr.io/o/i:`;
    for (const answer of ["manifest unknown", "name unknown: repository name not known to registry", 'StatusCode: 404, ""', "received unexpected HTTP status: 404 Not Found"])
        assert.equal(isMissing(`${reading} ${answer}`), true, answer);
    for (const answer of ["received unexpected HTTP status: 503 Service Unavailable", "unauthorized: authentication required", "i/o timeout", "lookup ghcr.io: host not found"])
        assert.equal(isMissing(`${reading} ${answer}`), false, answer);
});

test("without the secret the mirror is off, not broken", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "polaris-mirror-off-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const output = join(dir, "output");
    const script = fileURLToPath(new URL("mirror-project.mjs", import.meta.url));
    const run = spawnSync(process.execPath, [script], { encoding: "utf8", env: { ...process.env, MIRROR_PROJECT: PROJECT, MIRROR_TOKEN: "", GITHUB_OUTPUT: output } });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readFileSync(output, "utf8"), "off=true\n");
    const reports = readFileSync(new URL("mirror.yml", workflows), "utf8").split("- name: Report").slice(1);
    assert.equal(reports.length, 2);
    for (const report of reports) assert.ok(report.startsWith("\n        if: ${{ !cancelled() && steps.project.outputs.off != 'true' }}\n"));
});

test("the project is made a read-only copy, and an expiring token is said out loud", async (t) => {
    const s = await servers(t);
    s.state.project = { visibility: "public", issues_access_level: "enabled", builds_access_level: "enabled" };
    s.state.expires = "2027-12-01";
    const now = new Date("2026-12-31T00:00:00Z");
    assert.deepEqual(await prepareProject(s.gitlab, { now, log: quiet }), { username: "mirror-bot", expiry: null });
    assert.equal(s.state.project.issues_access_level, "disabled");
    assert.equal(s.state.project.builds_access_level, "disabled");
    s.state.expires = "2027-01-10";
    assert.match((await prepareProject(s.gitlab, { now, log: quiet })).expiry, /expires in 10 days/);
    s.state.project.visibility = "private";
    await assert.rejects(prepareProject(s.gitlab, { now, log: quiet }), /is private/);
    assert.equal(daysLeft(null), null);
});

test("a project path that is not one is refused before anything is asked", () => {
    for (const project of [undefined, "", "polaris", "https://gitlab.com/a/b", "a/../b", "a/b?x=1"])
        assert.throws(() => new GitLab({ project, token: TOKEN }), /namespace\/project/, String(project));
    assert.equal(packageFileName("Polaris Setup (x64).exe"), "Polaris-Setup--x64-.exe");
});

test("named tags are copied, and only the signatures of what they name", () => {
    const live = "a".repeat(64);
    const tags = ["latest", "latest-app-notes", `sha256-${live}`, `sha256-${live}.sig`, `sha256-${"b".repeat(64)}`];
    assert.deepEqual(selectTags(tags, [`sha256:${live}`]), tags.slice(0, 4));
});

const workflows = new URL("../workflows/", import.meta.url);

test("every image the publish workflow ships is mirrored", () => {
    const publish = readFileSync(new URL("dashboard-publish.yml", workflows), "utf8");
    const shipped = new Set([...publish.matchAll(/ghcr\.io\/fjrg2007\/(polaris-[a-z-]+)/g)].map((match) => match[1]));
    shipped.delete("polaris-buildcache");
    assert.deepEqual([...PACKAGES].sort(), [...shipped].sort());
});

// A server that builds its own image holds back an update while any check of the
// commit is red (update-service.ts, checksFor with no gates), and a scheduled run
// reports on main's newest commit. So a mirror that failed says so in an issue,
// and its check stays green.
test("no mirror job can turn a commit red, or be taken for one that gates the image", () => {
    const source = readFileSync(new URL("mirror.yml", workflows), "utf8");
    const jobs = source.slice(source.indexOf("\njobs:")).split(/\n(?= {2}[a-z-]+:\n)/).slice(1);
    const names = jobs.map((job) => /^ {2}([a-z-]+):/.exec(job)[1]);
    assert.deepEqual(names, ["mirror-code", "mirror-images"]);
    for (const job of jobs) {
        const steps = job.split(/\n {6}- /).slice(1);
        assert.ok(steps.length > 2);
        for (const step of steps) {
            assert.match(step, /\n {8}continue-on-error: true/, step.split("\n")[0]);
            assert.match(step, /\n {8}timeout-minutes: \d+/, step.split("\n")[0]);
        }
        const budget = steps.reduce((sum, step) => sum + Number(/timeout-minutes: (\d+)/.exec(step)[1]), 0);
        const limit = Number(/\n {4}timeout-minutes: (\d+)/.exec(job)[1]);
        assert.ok(budget < limit, `the steps can take ${budget} minutes, the job is stopped at ${limit}`);
    }
    for (const name of readdirSync(workflows)) {
        if (name === "mirror.yml") continue;
        assert.doesNotMatch(readFileSync(new URL(name, workflows), "utf8"), /GITLAB_MIRROR_/, name);
    }
});

// checksFor reads one page of 100 checks, newest first: runs that pile up on an
// idle main push the real results off it.
test("the mirror runs once a day and after a publish, never often enough to bury main's checks", () => {
    const source = readFileSync(new URL("mirror.yml", workflows), "utf8");
    const crons = [...source.matchAll(/- cron: "([^"]+)"/g)].map((match) => match[1]);
    assert.equal(crons.length, 1);
    assert.match(crons[0], /^\d+ \d+ \* \* \*$/);
    const triggers = source.slice(source.indexOf("\non:"), source.indexOf("\npermissions:"));
    assert.deepEqual([...triggers.matchAll(/^ {2}([a-z_]+):/gm)].map((match) => match[1]), ["schedule", "workflow_run", "workflow_dispatch"]);
    assert.match(triggers, /branches: \[main\]/);
});
