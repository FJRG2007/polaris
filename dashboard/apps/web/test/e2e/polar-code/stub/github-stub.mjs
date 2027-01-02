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
 * review.e2e.ts also drives it: `/_gh/commit` and `/_gh/pull` are a developer
 * pushing and opening a pull request, `/_gh/resolve` resolves a thread, and the
 * tunnel also takes api.github.com (a review run's container calls it) while
 * every other host is tunneled through to the real one. Reviews, comments and
 * threads are kept in memory and listed in `/_gh/state`.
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
import { connect } from "node:net";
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

const BOT = { id: 7, login: "night-app[bot]", type: "Bot" };
const bare = join(DIR, "repos", `${FULL}.git`);
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

const requests = [];
const unknown = [];
const pushes = [];
const merges = [];
/** @type {{ number: number, title: string, body: string, head: string, base: string, draft: boolean, mergedSha: string | null }[]} */
const pulls = [];
const reviews = [];
const reviewComments = [];
const issueComments = [];
const checks = [];
let ids = 1000;
const nextId = () => ++ids;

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

/** GitHub keeps every pull request's head under refs/pull/N/head. */
function syncPullRefs() {
    for (const pull of pulls) {
        const sha = shaOf(pull.head);
        if (sha) git(["update-ref", `refs/pull/${pull.number}/head`, sha]);
    }
}

/** A developer's commit on a branch, made in the bare repository. */
function commitFile({ branch, path, content, message, from = "main" }) {
    const parent = shaOf(branch) ?? shaOf(from);
    const index = join(DIR, `index-${nextId()}`);
    const env = { ...process.env, ...IDENTITY, GIT_INDEX_FILE: index };
    const run = (args, input) => execFileSync("git", args, { cwd: bare, env, input, encoding: "utf8" }).trim();
    run(["read-tree", parent]);
    const blob = run(["hash-object", "-w", "--stdin"], content);
    run(["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`]);
    const commit = run(["commit-tree", run(["write-tree"]), "-p", parent, "-m", message]);
    run(["update-ref", `refs/heads/${branch}`, commit]);
    rmSync(index, { force: true });
    syncPullRefs();
    return commit;
}

function filesBetween(base, head) {
    const lines = git(["diff", "--name-status", `${base}...${head}`]).split("\n").filter(Boolean);
    return lines.map((line) => {
        const [code, filename] = line.split("\t");
        const text = git(["diff", `${base}...${head}`, "--", filename]);
        const patch = text.slice(text.indexOf("\n@@") + 1);
        const count = (mark) => patch.split("\n").filter((row) => row.startsWith(mark)).length;
        return {
            sha: head,
            filename,
            status: code === "A" ? "added" : code === "D" ? "removed" : "modified",
            additions: count("+"),
            deletions: count("-"),
            changes: count("+") + count("-"),
            patch
        };
    });
}

const commitsIn = (range) => git(["rev-list", "--reverse", range]).split("\n").filter(Boolean).map(commitJson);

const commitJson = (sha) => ({
    sha,
    html_url: `https://github.com/${FULL}/commit/${sha}`,
    commit: { message: git(["log", "-1", "--format=%B", sha]), author: { name: "Stub", date: new Date().toISOString() } },
    author: USER,
    parents: []
});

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
    html_url: `https://github.com/${FULL}`,
    clone_url: `https://github.com/${FULL}.git`,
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
        node_id: `PR_${pull.number}`,
        labels: [],
        requested_reviewers: [],
        author_association: "OWNER",
        head: { ref: pull.head, sha, label: `${OWNER}:${pull.head}`, repo: repository() },
        base: { ref: pull.base, sha: shaOf(pull.base), label: `${OWNER}:${pull.base}`, repo: repository() }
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
        reviewThreads: { nodes: threadsOf(pull.number), pageInfo: { hasNextPage: false, endCursor: null } },
        reviews: { nodes: [] },
        // The aliases the session's pull request tab asks under.
        title: pull.title,
        commitList: { totalCount: 0, nodes: [] },
        conversation: { totalCount: 0, nodes: [] },
        reviewSummaries: {
            nodes: reviews
                .filter((review) => review.pull === pull.number && review.state !== "PENDING")
                .map((review) => ({
                    id: review.node_id,
                    state: review.state,
                    url: review.html_url,
                    submittedAt: review.submitted_at,
                    body: review.body,
                    author: { login: review.user.login, __typename: review.user.type }
                }))
        },
        threads: { nodes: threadsOf(pull.number) }
    };
}

/** One thread per comment that answers no other one. */
function threadsOf(number) {
    const roots = reviewComments.filter((comment) => comment.pull === number && !comment.in_reply_to_id);
    return roots.map((root) => {
        const all = reviewComments.filter((c) => c.id === root.id || c.in_reply_to_id === root.id);
        return {
            id: `THREAD_${root.id}`,
            isResolved: Boolean(root.resolvedBy),
            isOutdated: false,
            resolvedBy: root.resolvedBy ? { login: root.resolvedBy } : null,
            path: root.path,
            line: root.line,
            startLine: null,
            diffSide: "RIGHT",
            comments: {
                totalCount: all.length,
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: all.map((c) => ({
                    id: `COMMENT_${c.id}`,
                    databaseId: c.id,
                    body: c.body,
                    path: c.path,
                    line: c.line,
                    startLine: null,
                    originalLine: c.line,
                    originalStartLine: null,
                    diffHunk: "",
                    createdAt: c.created_at,
                    url: c.html_url,
                    author: { login: c.user.login.replace("[bot]", ""), __typename: c.user.type },
                    pullRequestReview: { databaseId: c.pull_request_review_id, author: { login: c.user.login } },
                    reactionGroups: [],
                    reactions: { nodes: [] }
                }))
            }
        };
    });
}

const userOf = (who) => (who === "user" ? { ...USER, type: "User" } : BOT);

function addComment(pull, review, input, who, replyTo = null) {
    const id = nextId();
    const comment = {
        id,
        node_id: `COMMENT_${id}`,
        pull: pull.number,
        pull_request_review_id: review?.id ?? null,
        in_reply_to_id: replyTo,
        path: input.path,
        line: input.line ?? null,
        original_line: input.line ?? null,
        side: input.side ?? "RIGHT",
        body: String(input.body ?? ""),
        commit_id: review?.commit_id ?? shaOf(pull.head),
        user: userOf(who),
        author_association: who === "user" ? "OWNER" : "NONE",
        created_at: new Date().toISOString(),
        html_url: `https://github.com/${FULL}/pull/${pull.number}#discussion_r${id}`
    };
    reviewComments.push(comment);
    return comment;
}

const EVENT_STATES = { APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED" };

function noContent(res) {
    res.writeHead(204);
    res.end();
}

/** Reviews, comments, reactions, checks and the reads a review run makes. */
function reviewApi(res, method, url, path, body, who) {
    const repo = `/repos/${FULL}`;
    if (!path.startsWith(`${repo}/`)) return null;
    const rest = path.slice(repo.length);
    const pullAt = (number) => pulls.find((entry) => entry.number === Number(number));
    const later = Number(url.searchParams.get("page") ?? 1) > 1;
    const notFound = () => json(res, 404, { message: "Not Found" });
    let found;
    if ((found = /^\/pulls\/(\d+)\/files$/.exec(rest))) {
        const pull = pullAt(found[1]);
        return json(res, 200, later ? [] : filesBetween(pull.base, headShaOf(pull)));
    }
    if ((found = /^\/pulls\/(\d+)\/commits$/.exec(rest))) {
        const pull = pullAt(found[1]);
        return json(res, 200, later ? [] : commitsIn(`${pull.base}..${headShaOf(pull)}`));
    }
    if ((found = /^\/compare\/(.+)\.\.\.(.+)$/.exec(rest))) {
        const [base, head] = [found[1], found[2]].map((ref) => decodeURIComponent(ref).replace(/^[^:]*:/, ""));
        const count = (range) => Number(git(["rev-list", "--count", range]));
        return json(res, 200, {
            status: "ahead",
            ahead_by: count(`${base}..${head}`),
            behind_by: count(`${head}..${base}`),
            total_commits: count(`${base}..${head}`),
            merge_base_commit: { sha: git(["merge-base", base, head]) },
            commits: commitsIn(`${base}..${head}`),
            files: filesBetween(base, head)
        });
    }
    if ((found = /^\/commits\/([0-9a-f]{40})$/.exec(rest))) return json(res, 200, commitJson(found[1]));
    if ((found = /^\/pulls\/(\d+)\/reviews$/.exec(rest))) {
        const pull = pullAt(found[1]);
        if (method === "GET") return json(res, 200, later ? [] : reviews.filter((entry) => entry.pull === pull.number));
        const id = nextId();
        const review = {
            id,
            node_id: `REVIEW_${id}`,
            pull: pull.number,
            state: EVENT_STATES[body.event] ?? "PENDING",
            body: String(body.body ?? ""),
            commit_id: body.commit_id ?? shaOf(pull.head),
            user: userOf(who),
            submitted_at: new Date().toISOString(),
            html_url: `https://github.com/${FULL}/pull/${pull.number}#pullrequestreview-${id}`
        };
        reviews.push(review);
        for (const comment of body.comments ?? []) addComment(pull, review, comment, who);
        return json(res, 200, review);
    }
    if ((found = /^\/pulls\/(\d+)\/reviews\/(\d+)(\/events|\/comments)?$/.exec(rest))) {
        const review = reviews.find((entry) => entry.id === Number(found[2]));
        if (!review) return notFound();
        if (found[3] === "/comments")
            return json(res, 200, later ? [] : reviewComments.filter((c) => c.pull_request_review_id === review.id));
        if (method === "POST") {
            review.state = EVENT_STATES[body.event] ?? "COMMENTED";
            review.body = body.body ?? review.body;
        }
        if (method === "DELETE") reviews.splice(reviews.indexOf(review), 1);
        return json(res, 200, review);
    }
    if ((found = /^\/pulls\/(\d+)\/comments$/.exec(rest)) && method === "GET")
        return json(res, 200, later ? [] : reviewComments.filter((c) => c.pull === Number(found[1])));
    if ((found = /^\/pulls\/(\d+)\/comments\/(\d+)\/replies$/.exec(rest))) {
        const root = reviewComments.find((c) => c.id === Number(found[2]));
        if (!root) return notFound();
        const input = { path: root.path, line: root.line, body: body.body };
        return json(res, 201, addComment(pullAt(found[1]), null, input, who, root.id));
    }
    if ((found = /^\/pulls\/comments\/(\d+)$/.exec(rest))) {
        const comment = reviewComments.find((c) => c.id === Number(found[1]));
        if (!comment) return notFound();
        if (method === "PATCH") comment.body = body.body;
        return json(res, 200, comment);
    }
    if ((found = /^\/issues\/(\d+)\/comments$/.exec(rest))) {
        const number = Number(found[1]);
        if (method === "GET") return json(res, 200, later ? [] : issueComments.filter((c) => c.issue === number));
        const id = nextId();
        const now = new Date().toISOString();
        const comment = {
            id,
            node_id: `IC_${id}`,
            issue: number,
            body: String(body.body ?? ""),
            user: userOf(who),
            created_at: now,
            updated_at: now,
            html_url: `https://github.com/${FULL}/pull/${number}#issuecomment-${id}`
        };
        issueComments.push(comment);
        return json(res, 201, comment);
    }
    if ((found = /^\/issues\/comments\/(\d+)$/.exec(rest))) {
        const comment = issueComments.find((c) => c.id === Number(found[1]));
        if (!comment) return notFound();
        if (method === "PATCH") comment.body = String(body.body ?? "");
        if (method === "DELETE") {
            issueComments.splice(issueComments.indexOf(comment), 1);
            return noContent(res);
        }
        return json(res, 200, comment);
    }
    if (/\/reactions(\/\d+)?$/.test(rest))
        return method === "GET" ? json(res, 200, []) : json(res, 201, { id: nextId() });
    if ((found = /^\/issues\/(\d+)$/.exec(rest)) && method === "GET") {
        const pull = pullAt(found[1]);
        if (!pull) return notFound();
        return json(res, 200, { ...pullJson(pull), pull_request: { url: pullJson(pull).html_url } });
    }
    if (/^\/collaborators\/[^/]+\/permission$/.test(rest)) return json(res, 200, { permission: "admin" });
    if (rest === "/check-runs" && method === "POST") {
        const check = { id: nextId(), ...body };
        checks.push(check);
        return json(res, 201, check);
    }
    if ((found = /^\/check-runs\/(\d+)$/.exec(rest))) {
        const check = checks.find((entry) => entry.id === Number(found[1]));
        if (!check) return notFound();
        if (method === "PATCH") Object.assign(check, body);
        return json(res, 200, check);
    }
    if (/^\/statuses\/[0-9a-f]{40}$/.test(rest)) return json(res, 201, { id: nextId(), ...body });
    if (rest === "/git/refs" && method === "POST") {
        git(["update-ref", body.ref, body.sha]);
        return json(res, 201, { ref: body.ref, object: { sha: body.sha } });
    }
    if (rest.startsWith("/git/refs/") && method === "DELETE") {
        git(["update-ref", "-d", decodeURIComponent(rest.slice("/git/".length))]);
        return noContent(res);
    }
    return null;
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
    syncPullRefs();
    return json(res, 201, pullJson(pull));
}

/** The repository's own calls, or null when the path is none of them. */
function repositoryApi(res, method, url, path, body, who) {
    const repo = `/repos/${FULL}`;
    let found;
    if (method === "GET" && path === repo) return json(res, 200, repository());
    if (path === `${repo}/branches` && method === "GET") {
        const first = (url.searchParams.get("page") ?? "1") === "1";
        const names = first ? git(["for-each-ref", "--format=%(refname:short)", "refs/heads"]).split("\n").filter(Boolean) : [];
        return json(res, 200, names.map((name) => ({ name, commit: { sha: shaOf(name) }, protected: false })));
    }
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
        if (method === "GET" && !found[2]) {
            if (!String(res.req.headers.accept).includes(".diff")) return json(res, 200, pullJson(pull));
            res.writeHead(200, { "content-type": "text/plain" });
            return void res.end(git(["diff", `${pull.base}...${headShaOf(pull)}`]));
        }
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

/** The pull request, and resolving or reopening one of its threads. */
function graphql(res, body, who) {
    const vars = body.variables ?? {};
    if (/\bviewer\b/.test(body.query ?? "")) {
        const { id, login } = userOf(who);
        return json(res, 200, { data: { viewer: { login, databaseId: id } } });
    }
    const resolve = /\b(resolve|unresolve)ReviewThread\b/.exec(body.query ?? "");
    if (resolve) {
        const id = Number(String(vars.threadId ?? vars.thread_id ?? vars.id).replace("THREAD_", ""));
        const root = reviewComments.find((c) => c.id === id);
        const resolved = resolve[1] === "resolve";
        if (root) root.resolvedBy = resolved ? userOf(who).login : null;
        const thread = { id: `THREAD_${id}`, isResolved: resolved };
        return json(res, 200, { data: { [`${resolve[1]}ReviewThread`]: { thread } } });
    }
    const number = vars.number ?? vars.prNumber ?? vars.pullNumber;
    const pull = pulls.find((entry) => entry.number === number);
    return json(res, 200, { data: { repository: { pullRequest: pull ? pullNode(pull) : null } } });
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
    else if (path === "/installation/token" && req.method === "DELETE") answered = noContent(res);
    else if (path === "/graphql" && req.method === "POST") answered = graphql(res, body, who);
    else {
        answered = reviewApi(res, req.method, url, path, body, who);
        if (answered === null) answered = repositoryApi(res, req.method, url, path, body, who);
    }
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
            syncPullRefs();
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
        // A remote written without `.git`, which GitHub also serves.
        if (url.pathname.startsWith(`/${FULL}/`) && /\/(info\/refs|git-(upload|receive)-pack)$/.test(url.pathname)) {
            url.pathname = url.pathname.replace(`/${FULL}/`, `/${FULL}.git/`);
            return await smartHttp(req, res, url);
        }
        if (req.method === "POST" && url.pathname.startsWith("/_gh/")) {
            const body = JSON.parse((await readBody(req)).toString("utf8"));
            if (url.pathname === "/_gh/commit") return json(res, 200, { sha: commitFile(body) });
            if (url.pathname === "/_gh/pull") return createPull(res, body);
            if (url.pathname === "/_gh/resolve") {
                const root = reviewComments.find((c) => c.id === body.commentId);
                if (root) root.resolvedBy = body.by;
                return json(res, root ? 200 : 404, {});
            }
        }
        if (url.pathname === "/_gh/requests") return json(res, 200, requests);
        if (url.pathname === "/_gh/state")
            return json(res, 200, {
                branches: branches(),
                pulls: pulls.map(pullJson),
                pushes,
                merges,
                reviews: reviews.filter((review) => review.state !== "PENDING"),
                reviewComments,
                issueComments,
                unknown
            });
        if (url.pathname.startsWith("/_gh/text/")) {
            const [branch, ...file] = url.pathname.slice("/_gh/text/".length).split("/");
            res.writeHead(200, { "content-type": "text/plain" });
            return void res.end(git(["show", `${shaOf(branch)}:${file.join("/")}`]));
        }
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
        if (req.url !== "github.com:443" && req.url !== "api.github.com:443") {
            // A review run installs its tools through the same proxy.
            const [host, port] = String(req.url).split(":");
            const upstream = connect(Number(port), host, () => {
                socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
                upstream.write(head);
                upstream.pipe(socket).pipe(upstream);
            });
            upstream.on("error", () => socket.destroy());
            socket.on("close", () => upstream.destroy());
            return;
        }
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) socket.unshift(head);
        tls.emit("connection", socket);
    });
}
server.listen(PORT, "0.0.0.0", () => console.log(`The GitHub stub listens on ${PORT}.`));
