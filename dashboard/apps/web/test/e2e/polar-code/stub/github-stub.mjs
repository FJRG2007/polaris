/**
 * A small GitHub for the night test (night.e2e.ts): the REST and GraphQL calls
 * the product makes from a task to its merged pull request, and git over smart
 * HTTP on one bare repository, through `git http-backend`.
 *
 * One port serves three things:
 *   - plain HTTP: the API, as the dashboard reaches it through redirect.mjs
 *     (`/_to/api.github.com/...`), and `/_gh/state`, `/_gh/requests` for the test;
 *   - CONNECT github.com:443: the session machine's git uses this as its proxy
 *     for https://github.com/ (ci/session-overlay.sh), so its remote, its
 *     credential helper and TLS verification are the real ones;
 *   - inside that tunnel, git.
 *
 * Every call needs one of the fixture tokens (or the App's signed JWT), so a
 * lost sign-in fails the test. A path it does not know is logged, listed in
 * `/_gh/state` and answered 404. A pull request's check fails while its head
 * holds `night-broken.txt`.
 *
 * Fixture only. Reads E2E_GITHUB_PORT (4030), E2E_GITHUB_DIR (work folder),
 * E2E_GITHUB_TLS_DIR (server.key, server.pem) and writes the App's private key
 * to E2E_GITHUB_APP_KEY.
 */

import { join } from "node:path";
import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync, verify } from "node:crypto";
import { createServer as createTlsServer } from "node:https";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const PORT = Number(process.env.E2E_GITHUB_PORT ?? 4030);
const DIR = process.env.E2E_GITHUB_DIR ?? join(process.cwd(), ".github-stub");
const TLS_DIR = process.env.E2E_GITHUB_TLS_DIR ?? "";
const APP_KEY_FILE = process.env.E2E_GITHUB_APP_KEY ?? "";

const OWNER = "night-owner";
const REPO = "night-repo";
const FULL = `${OWNER}/${REPO}`;
const USER_TOKEN = "gho_e2e_user_fixture_not_a_secret";
const INSTALL_TOKEN = "ghs_e2e_install_fixture_not_a_secret";
const USER = { id: 4242, login: OWNER, name: "Night Owner", email: null, avatar_url: null };
const PERMISSIONS = { contents: "write", pull_requests: "write", checks: "read", metadata: "read" };
const BROKEN = "night-broken.txt";

const bare = join(DIR, "repos", `${FULL}.git`);
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

const requests = [];
const unknown = [];
const pushes = [];
const merges = [];
/** @type {{ number: number, title: string, body: string, head: string, base: string, draft: boolean, mergedSha: string | null }[]} */
const pulls = [];

const IDENTITY = {
    GIT_AUTHOR_NAME: "Stub",
    GIT_AUTHOR_EMAIL: "stub@example.com",
    GIT_COMMITTER_NAME: "Stub",
    GIT_COMMITTER_EMAIL: "stub@example.com"
};

function git(args, cwd = bare, errors = "inherit") {
    const options = { cwd, env: { ...process.env, ...IDENTITY }, encoding: "utf8", stdio: ["ignore", "pipe", errors] };
    return execFileSync("git", args, options).trim();
}

/** The commit a branch is on, or null. */
function shaOf(branch) {
    try {
        return git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
    } catch {
        return null;
    }
}

function branches() {
    const lines = git(["for-each-ref", "--format=%(refname:lstrip=2) %(objectname)", "refs/heads"]);
    return Object.fromEntries(lines.split("\n").filter(Boolean).map((line) => line.split(" ")));
}

function checkFails(sha) {
    try {
        git(["cat-file", "-e", `${sha}:${BROKEN}`], bare, "ignore");
        return true;
    } catch {
        return false;
    }
}

function makeRepository() {
    rmSync(DIR, { recursive: true, force: true });
    mkdirSync(bare, { recursive: true });
    git(["init", "--quiet", "--bare", "--initial-branch=main"]);
    git(["config", "http.receivepack", "true"]);
    const seed = join(DIR, "seed");
    git(["clone", "--quiet", bare, seed], DIR);
    writeFileSync(join(seed, "README.md"), "# Night repository\n\nA fixture the night test works in.\n");
    git(["add", "README.md"], seed);
    git(["commit", "--quiet", "-m", "first commit"], seed);
    git(["push", "--quiet", "origin", "HEAD:refs/heads/main"], seed);
}

const repository = () => ({
    id: 99,
    name: REPO,
    full_name: FULL,
    owner: { login: OWNER, type: "User" },
    private: true,
    fork: false,
    default_branch: "main",
    permissions: { admin: true, push: true, pull: true }
});

function headShaOf(pull) {
    return pull.mergedSha ?? shaOf(pull.head);
}

function pullJson(pull) {
    const sha = headShaOf(pull);
    const merged = pull.mergedSha !== null;
    return {
        number: pull.number,
        html_url: `https://github.com/${FULL}/pull/${pull.number}`,
        title: pull.title,
        body: pull.body,
        state: merged ? "closed" : "open",
        draft: pull.draft,
        merged,
        merged_at: merged ? new Date().toISOString() : null,
        mergeable: true,
        mergeable_state: sha && checkFails(sha) ? "unstable" : "clean",
        user: USER,
        head: { ref: pull.head, sha, label: `${OWNER}:${pull.head}` },
        base: { ref: pull.base, sha: shaOf(pull.base) }
    };
}

const checkRun = (failed) => ({
    name: "night-check",
    status: "completed",
    conclusion: failed ? "failure" : "success",
    html_url: `https://github.com/${FULL}/runs/1`,
    output: failed
        ? { title: "night-check failed", summary: `NIGHT-FIX: ${BROKEN} must not be committed.`, text: null }
        : { title: "night-check passed", summary: null, text: null }
});

function pullNode(pull) {
    const sha = headShaOf(pull);
    const failed = Boolean(sha && checkFails(sha));
    const merged = pull.mergedSha !== null;
    const conclusion = failed ? "FAILURE" : "SUCCESS";
    const context = {
        __typename: "CheckRun",
        name: "night-check",
        status: "COMPLETED",
        conclusion,
        databaseId: 1,
        detailsUrl: `https://github.com/${FULL}/runs/1`,
        checkSuite: null
    };
    const rollup = { state: conclusion, contexts: { nodes: [context], pageInfo: { hasNextPage: false } } };
    return {
        number: pull.number,
        url: `https://github.com/${FULL}/pull/${pull.number}`,
        state: merged ? "MERGED" : "OPEN",
        isDraft: pull.draft,
        merged,
        closed: merged,
        mergeable: "MERGEABLE",
        mergeStateStatus: failed ? "UNSTABLE" : "CLEAN",
        reviewDecision: null,
        headRefOid: sha,
        headRefName: pull.head,
        baseRefName: pull.base,
        commits: { nodes: [{ commit: { statusCheckRollup: rollup } }] },
        reviewThreads: { nodes: [] },
        reviews: { nodes: [] }
    };
}

function json(res, status, body, headers = {}) {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => resolve(Buffer.concat(chunks)));
        req.on("error", reject);
    });
}

/** Whose call this is: the person's token, the installation's, the App, or nobody. */
function caller(req) {
    const header = String(req.headers.authorization ?? "");
    const [scheme, value = ""] = header.split(" ");
    if (scheme.toLowerCase() === "basic") {
        const password = Buffer.from(value, "base64").toString("utf8").split(":").slice(1).join(":");
        return password === USER_TOKEN ? "user" : password === INSTALL_TOKEN ? "install" : null;
    }
    if (value === USER_TOKEN) return "user";
    if (value === INSTALL_TOKEN) return "install";
    const parts = value.split(".");
    if (parts.length !== 3) return null;
    const signed = verify(
        "RSA-SHA256",
        Buffer.from(`${parts[0]}.${parts[1]}`),
        publicKey,
        Buffer.from(parts[2], "base64url")
    );
    return signed ? "app" : null;
}

/** A real merge into the base branch, as a merge commit whatever method was asked. */
function merge(pull, sha, who) {
    const head = shaOf(pull.head);
    if (!head || (sha && sha !== head)) return { status: 409, body: { message: "Head branch was modified." } };
    if (checkFails(head)) return { status: 405, body: { message: "Required status check is failing." } };
    const base = shaOf(pull.base);
    const tree = git(["merge-tree", "--write-tree", base, head]).split("\n")[0];
    const commit = git(["commit-tree", tree, "-p", base, "-p", head, "-m", `Merge pull request #${pull.number}`]);
    git(["update-ref", `refs/heads/${pull.base}`, commit, base]);
    pull.mergedSha = head;
    merges.push({ number: pull.number, by: who, commit });
    return { status: 200, body: { merged: true, sha: commit, message: "Pull Request successfully merged" } };
}

function appApi(res, method, path, who) {
    if (who !== "app") return json(res, 401, { message: "A JSON web token is required" });
    const installation = { id: 1, account: { login: OWNER, type: "User" }, permissions: PERMISSIONS };
    if (method === "GET" && path === "/app")
        return json(res, 200, { id: 100001, slug: "night-app", permissions: PERMISSIONS, events: [] });
    if (method === "GET" && path === "/app/installations") return json(res, 200, [installation]);
    if (method === "POST" && path === "/app/installations/1/access_tokens") {
        const expires_at = new Date(Date.now() + 3_600_000).toISOString();
        return json(res, 201, { token: INSTALL_TOKEN, expires_at });
    }
    return null;
}

function userApi(res, method, path) {
    if (method !== "GET") return null;
    if (path === "/user") return json(res, 200, USER);
    if (path === "/user/installations") {
        const installation = {
            id: 1,
            account: { login: OWNER, type: "User" },
            repository_selection: "all",
            html_url: "https://github.com/settings/installations/1"
        };
        return json(res, 200, { total_count: 1, installations: [installation] });
    }
    if (path === "/user/installations/1/repositories")
        return json(res, 200, { total_count: 1, repositories: [repository()] });
    if (path === "/user/repos") return json(res, 200, [repository()]);
    return null;
}

function createPull(res, body) {
    const head = String(body.head ?? "");
    const base = String(body.base ?? "");
    if (!shaOf(head) || !shaOf(base))
        return json(res, 422, { message: "Validation Failed", errors: [{ field: "head", code: "invalid" }] });
    if (pulls.some((pull) => pull.head === head && pull.mergedSha === null))
        return json(res, 422, { message: `A pull request already exists for ${OWNER}:${head}.` });
    if (git(["rev-list", "--count", `${base}..${head}`]) === "0")
        return json(res, 422, { message: `No commits between ${base} and ${head}` });
    const pull = {
        number: pulls.length + 1,
        title: String(body.title ?? ""),
        body: String(body.body ?? ""),
        head,
        base,
        draft: body.draft === true,
        mergedSha: null
    };
    pulls.push(pull);
    return json(res, 201, pullJson(pull));
}

/** The repository's own calls, or null when the path is none of them. */
function repositoryApi(res, method, url, path, body, who) {
    const repo = `/repos/${FULL}`;
    let found;
    if (method === "GET" && path === repo) return json(res, 200, repository());
    if (path === `${repo}/pulls` && method === "POST") return createPull(res, body);
    if (path === `${repo}/pulls` && method === "GET") {
        const head = url.searchParams.get("head")?.split(":").slice(1).join(":");
        const state = url.searchParams.get("state") ?? "open";
        const list = pulls
            .filter((pull) => !head || pull.head === head)
            .map(pullJson)
            .filter((pull) => state === "all" || pull.state === state);
        return json(res, 200, list.reverse());
    }
    if ((found = new RegExp(`^${repo}/pulls/(\\d+)(/merge)?$`).exec(path))) {
        const pull = pulls.find((entry) => entry.number === Number(found[1]));
        if (!pull) return json(res, 404, { message: "Not Found" });
        if (method === "GET" && !found[2]) return json(res, 200, pullJson(pull));
        if (method === "PUT" && found[2]) {
            const answer = merge(pull, body.sha, who);
            return json(res, answer.status, answer.body);
        }
    }
    if ((found = new RegExp(`^${repo}/commits/([0-9a-f]{40})/(check-runs|status)$`).exec(path))) {
        if (found[2] === "status") return json(res, 200, { state: "success", statuses: [] });
        return json(res, 200, { total_count: 1, check_runs: [checkRun(checkFails(found[1]))] });
    }
    // Templates and rule files the repository does not have.
    if (method === "GET" && path.startsWith(`${repo}/contents/`)) return json(res, 404, { message: "Not Found" });
    return null;
}

/** One API call, its path without the `/_to/api.github.com` the redirect adds. */
async function api(req, res, url, path) {
    const raw = await readBody(req);
    const body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
    const who = caller(req);
    requests.push({ at: Date.now(), method: req.method, path: `${path}${url.search}`, who });
    if (!who) return json(res, 401, { message: "Bad credentials" });
    let answered;
    if (path === "/app" || path.startsWith("/app/")) answered = appApi(res, req.method, path, who);
    else if (path === "/user" || path.startsWith("/user/")) answered = userApi(res, req.method, path);
    else if (path === "/graphql" && req.method === "POST") {
        const pull = pulls.find((entry) => entry.number === body.variables?.number);
        answered = json(res, 200, { data: { repository: { pullRequest: pull ? pullNode(pull) : null } } });
    } else answered = repositoryApi(res, req.method, url, path, body, who);
    // `json` answers undefined, a path nobody knows null.
    if (answered !== null) return;
    unknown.push(`${req.method} ${path}${url.search}`);
    console.log(`github stub: no such path: ${req.method} ${path}${url.search}`);
    json(res, 404, { message: "Not Found" });
}

/** Git's smart HTTP, handed to `git http-backend` as a CGI program. */
async function smartHttp(req, res, url) {
    const who = caller(req);
    requests.push({ at: Date.now(), method: req.method, path: `${url.pathname}${url.search}`, who });
    if (who !== "user" && who !== "install") {
        res.writeHead(401, { "www-authenticate": 'Basic realm="GitHub"' });
        res.end();
        return;
    }
    const input = await readBody(req);
    const receiving = req.method === "POST" && url.pathname.endsWith("/git-receive-pack");
    const before = receiving ? branches() : null;
    const child = spawn("git", ["http-backend"], {
        env: {
            ...process.env,
            GIT_PROJECT_ROOT: join(DIR, "repos"),
            GIT_HTTP_EXPORT_ALL: "1",
            PATH_INFO: url.pathname,
            QUERY_STRING: url.search.slice(1),
            REQUEST_METHOD: req.method,
            CONTENT_TYPE: req.headers["content-type"] ?? "",
            CONTENT_LENGTH: String(input.length),
            HTTP_CONTENT_ENCODING: req.headers["content-encoding"] ?? "",
            GIT_PROTOCOL: req.headers["git-protocol"] ?? "",
            REMOTE_USER: who
        },
        stdio: ["pipe", "pipe", "inherit"]
    });
    const out = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
    child.on("close", () => {
        const answer = Buffer.concat(out);
        const end = answer.indexOf("\r\n\r\n");
        if (end < 0) {
            res.writeHead(500);
            res.end();
            return;
        }
        let status = 200;
        const headers = {};
        for (const line of answer.subarray(0, end).toString("utf8").split("\r\n")) {
            const at = line.indexOf(":");
            const name = line.slice(0, at).toLowerCase();
            const value = line.slice(at + 1).trim();
            if (name === "status") status = Number(value.split(" ")[0]);
            else headers[name] = value;
        }
        if (before) {
            for (const [branch, sha] of Object.entries(branches())) {
                if (before[branch] !== sha) pushes.push({ at: Date.now(), branch, sha, by: who });
            }
        }
        res.writeHead(status, headers);
        res.end(answer.subarray(end + 4));
    });
}

async function handle(req, res) {
    try {
        const url = new URL(req.url ?? "/", "http://stub");
        if (url.pathname.startsWith(`/${FULL}.git/`)) return await smartHttp(req, res, url);
        if (url.pathname === "/_gh/requests") return json(res, 200, requests);
        if (url.pathname === "/_gh/state")
            return json(res, 200, { branches: branches(), pulls: pulls.map(pullJson), pushes, merges, unknown });
        if (url.pathname.startsWith("/_gh/files/")) {
            const sha = shaOf(decodeURIComponent(url.pathname.slice("/_gh/files/".length)));
            return json(res, 200, sha ? git(["ls-tree", "-r", "--name-only", sha]).split("\n") : []);
        }
        return await api(req, res, url, url.pathname.replace(/^\/_to\/api\.github\.com/, ""));
    } catch (caught) {
        console.error("github stub:", caught);
        if (!res.headersSent) json(res, 500, { message: "stub failure" });
    }
}

makeRepository();
if (APP_KEY_FILE) writeFileSync(APP_KEY_FILE, privateKey.export({ type: "pkcs8", format: "pem" }));

const server = createServer(handle);
if (TLS_DIR) {
    const tls = createTlsServer(
        { key: readFileSync(join(TLS_DIR, "server.key")), cert: readFileSync(join(TLS_DIR, "server.pem")) },
        handle
    );
    server.on("connect", (req, socket, head) => {
        socket.on("error", () => undefined);
        if (req.url !== "github.com:443") {
            socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
            return;
        }
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) socket.unshift(head);
        tls.emit("connection", socket);
    });
}
server.listen(PORT, "0.0.0.0", () => console.log(`The GitHub stub listens on ${PORT}.`));
