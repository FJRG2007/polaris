/**
 * GitHub, through its REST API (https://docs.github.com/en/rest), with a
 * personal access token or a GitHub App token as the connection.
 *
 * Numbers that come from earlier steps (an issue, a pull request) are text
 * fields, so `{{trigger.payload.number}}` can fill them.
 */

import type { PackageManifestInput } from "../registry";

const API = "https://api.github.com";
const HEADERS = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
const REPO = `${API}/repos/{{input.owner}}/{{input.repo}}`;

const owner = { key: "owner", kind: "string", label: "Owner", hint: "The user or organization the repository belongs to.", required: true, max: 100 } as const;
const repo = { key: "repo", kind: "string", label: "Repository", required: true, max: 100 } as const;
const number = (label: string) => ({ key: "number", kind: "string", label, required: true, max: 20 }) as const;
const state = (choices: readonly string[]) =>
    ({
        key: "state",
        kind: "choice",
        label: "State",
        options: choices.map((value) => ({ value, label: value[0]!.toUpperCase() + value.slice(1) }))
    }) as const;

/** Creates or updates one file: reads its current sha first, since GitHub needs it to replace a file. */
const PUT_FILE = String.raw`
const input = items[0];
const base = "https://api.github.com/repos/" + encodeURIComponent(input.owner) + "/" + encodeURIComponent(input.repo) + "/contents/" + input.path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
const query = input.branch ? { ref: input.branch } : {};
const current = await http({ method: "GET", url: base, headers, query });
if (current.status !== 200 && current.status !== 404) throw new Error("GitHub answered " + current.status + " reading the file.");
const bytes = [];
for (const char of input.content) {
    let code = char.codePointAt(0);
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
}
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
let encoded = "";
for (let at = 0; at < bytes.length; at += 3) {
    const [a, b = 0, c = 0] = bytes.slice(at, at + 3);
    const word = (a << 16) | (b << 8) | c;
    encoded += alphabet[(word >> 18) & 63] + alphabet[(word >> 12) & 63];
    encoded += at + 1 < bytes.length ? alphabet[(word >> 6) & 63] : "=";
    encoded += at + 2 < bytes.length ? alphabet[word & 63] : "=";
}
const body = { message: input.message, content: encoded };
if (input.branch) body.branch = input.branch;
if (current.status === 200 && current.body && current.body.sha) body.sha = current.body.sha;
const written = await http({ method: "PUT", url: base, headers, body });
if (written.status !== 200 && written.status !== 201) throw new Error("GitHub answered " + written.status + " writing the file.");
return { created: written.status === 201, path: written.body.content.path, sha: written.body.content.sha, commit: written.body.commit.sha, url: written.body.content.html_url };
`;

export const GITHUB: PackageManifestInput = {
    id: "github",
    version: "1.0.0",
    name: "GitHub",
    description: "Repositories, files, pull requests, issues, comments and releases.",
    icon: "github",
    category: "developer",
    hosts: ["api.github.com"],
    auth: { kind: "token", in: "header", name: "authorization", prefix: "Bearer " },
    rateLimit: { requests: 5000, perSeconds: 3600 },
    credentialHelp: "https://github.com/settings/personal-access-tokens",
    triggers: [
        { id: "pullRequestOpened", version: 1, label: "Pull request opened", node: "core.onEvent", preset: "codePullRequestOpened" },
        { id: "pullRequestMerged", version: 1, label: "Pull request merged", node: "core.onEvent", preset: "codePullRequestMerged" },
        { id: "issueOpened", version: 1, label: "Issue opened", node: "core.onEvent", preset: "codeIssueOpened" },
        { id: "webhook", version: 1, label: "Webhook from GitHub", node: "core.webhook" }
    ],
    actions: [
        {
            id: "getRepository",
            version: 1,
            label: "Get a repository",
            fields: [owner, repo],
            output: ["full_name", "default_branch", "private", "html_url", "stargazers_count", "open_issues_count"],
            idempotent: true,
            run: { kind: "request", request: { method: "GET", url: REPO, headers: HEADERS } }
        },
        {
            id: "listRepositories",
            version: 1,
            label: "List my repositories",
            description: "Repositories the connection's account can reach.",
            fields: [
                { key: "visibility", kind: "choice", label: "Visibility", options: [{ value: "all", label: "All" }, { value: "public", label: "Public" }, { value: "private", label: "Private" }] },
                { key: "sort", kind: "choice", label: "Sort by", options: [{ value: "updated", label: "Updated" }, { value: "created", label: "Created" }, { value: "pushed", label: "Pushed" }, { value: "full_name", label: "Name" }] }
            ],
            idempotent: true,
            run: {
                kind: "request",
                request: { method: "GET", url: `${API}/user/repos`, headers: HEADERS, query: { visibility: "{{input.visibility}}", sort: "{{input.sort}}", per_page: "100" } },
                pagination: { kind: "linkHeader", maxPages: 5 }
            }
        },
        {
            id: "createRepository",
            version: 1,
            label: "Create a repository",
            description: "Under the connection's own account.",
            fields: [
                { key: "name", kind: "string", label: "Name", required: true, max: 100 },
                { key: "description", kind: "string", label: "Description", max: 350 },
                { key: "private", kind: "boolean", label: "Private" },
                { key: "autoInit", kind: "boolean", label: "Start with a README" }
            ],
            output: ["full_name", "html_url", "default_branch"],
            run: {
                kind: "request",
                request: { method: "POST", url: `${API}/user/repos`, headers: HEADERS, body: { name: "{{input.name}}", description: "{{input.description}}", private: "{{input.private}}", auto_init: "{{input.autoInit}}" } }
            }
        },
        {
            id: "getFile",
            version: 1,
            label: "Read a file",
            description: "The file's text, from a branch, tag or commit.",
            fields: [owner, repo, { key: "path", kind: "string", label: "Path", required: true, max: 1000, format: "path" }, { key: "ref", kind: "string", label: "Branch, tag or commit", max: 250 }],
            idempotent: true,
            run: {
                kind: "request",
                request: { method: "GET", url: `${REPO}/contents/{{input.path}}`, headers: { ...HEADERS, accept: "application/vnd.github.raw+json" }, query: { ref: "{{input.ref}}" } }
            }
        },
        {
            id: "putFile",
            version: 1,
            label: "Create or update a file",
            description: "Commits the text as the file's new content.",
            fields: [
                owner,
                repo,
                { key: "path", kind: "string", label: "Path", required: true, max: 1000, format: "path" },
                { key: "content", kind: "text", label: "Content", required: true, max: 20000 },
                { key: "message", kind: "string", label: "Commit message", required: true, max: 200 },
                { key: "branch", kind: "string", label: "Branch", hint: "Empty: the default branch.", max: 250 }
            ],
            output: ["created", "path", "sha", "commit", "url"],
            run: { kind: "code", source: PUT_FILE }
        },
        {
            id: "listPullRequests",
            version: 1,
            label: "List pull requests",
            fields: [owner, repo, state(["open", "closed", "all"]), { key: "base", kind: "string", label: "Base branch", max: 250 }],
            idempotent: true,
            run: {
                kind: "request",
                request: { method: "GET", url: `${REPO}/pulls`, headers: HEADERS, query: { state: "{{input.state}}", base: "{{input.base}}", per_page: "100" } },
                pagination: { kind: "linkHeader", maxPages: 5 }
            }
        },
        {
            id: "getPullRequest",
            version: 1,
            label: "Get a pull request",
            fields: [owner, repo, number("Pull request number")],
            output: ["title", "state", "merged", "mergeable", "html_url", "head", "base", "user"],
            idempotent: true,
            run: { kind: "request", request: { method: "GET", url: `${REPO}/pulls/{{input.number}}`, headers: HEADERS } }
        },
        {
            id: "createPullRequest",
            version: 1,
            label: "Open a pull request",
            fields: [
                owner,
                repo,
                { key: "title", kind: "string", label: "Title", required: true, max: 256 },
                { key: "head", kind: "string", label: "From branch", required: true, max: 250 },
                { key: "base", kind: "string", label: "Into branch", required: true, max: 250 },
                { key: "body", kind: "text", label: "Description", max: 20000 },
                { key: "draft", kind: "boolean", label: "Draft" }
            ],
            output: ["number", "html_url", "state"],
            run: {
                kind: "request",
                request: { method: "POST", url: `${REPO}/pulls`, headers: HEADERS, body: { title: "{{input.title}}", head: "{{input.head}}", base: "{{input.base}}", body: "{{input.body}}", draft: "{{input.draft}}" } }
            }
        },
        {
            id: "updatePullRequest",
            version: 1,
            label: "Update a pull request",
            description: "Only the fields filled in change.",
            fields: [owner, repo, number("Pull request number"), { key: "title", kind: "string", label: "Title", max: 256 }, { key: "body", kind: "text", label: "Description", max: 20000 }, state(["open", "closed"]), { key: "base", kind: "string", label: "Into branch", max: 250 }],
            output: ["number", "html_url", "state"],
            run: {
                kind: "request",
                request: { method: "PATCH", url: `${REPO}/pulls/{{input.number}}`, headers: HEADERS, body: { title: "{{input.title}}", body: "{{input.body}}", state: "{{input.state}}", base: "{{input.base}}" } }
            }
        },
        {
            id: "mergePullRequest",
            version: 1,
            label: "Merge a pull request",
            fields: [
                owner,
                repo,
                number("Pull request number"),
                { key: "method", kind: "choice", label: "Merge method", options: [{ value: "merge", label: "Merge commit" }, { value: "squash", label: "Squash" }, { value: "rebase", label: "Rebase" }] },
                { key: "commitTitle", kind: "string", label: "Commit title", max: 256 },
                { key: "commitMessage", kind: "text", label: "Commit message", max: 20000 }
            ],
            output: ["merged", "sha", "message"],
            run: {
                kind: "request",
                request: { method: "PUT", url: `${REPO}/pulls/{{input.number}}/merge`, headers: HEADERS, body: { merge_method: "{{input.method}}", commit_title: "{{input.commitTitle}}", commit_message: "{{input.commitMessage}}" } }
            }
        },
        {
            id: "listIssues",
            version: 1,
            label: "List issues",
            description: "Pull requests are listed too: GitHub counts them as issues.",
            fields: [owner, repo, state(["open", "closed", "all"]), { key: "labels", kind: "string", label: "Labels", hint: "Comma separated.", max: 500 }, { key: "assignee", kind: "string", label: "Assignee", max: 100 }],
            idempotent: true,
            run: {
                kind: "request",
                request: { method: "GET", url: `${REPO}/issues`, headers: HEADERS, query: { state: "{{input.state}}", labels: "{{input.labels}}", assignee: "{{input.assignee}}", per_page: "100" } },
                pagination: { kind: "linkHeader", maxPages: 5 }
            }
        },
        {
            id: "getIssue",
            version: 1,
            label: "Get an issue",
            fields: [owner, repo, number("Issue number")],
            output: ["title", "body", "state", "labels", "assignees", "html_url", "user"],
            idempotent: true,
            run: { kind: "request", request: { method: "GET", url: `${REPO}/issues/{{input.number}}`, headers: HEADERS } }
        },
        {
            id: "createIssue",
            version: 1,
            label: "Open an issue",
            fields: [
                owner,
                repo,
                { key: "title", kind: "string", label: "Title", required: true, max: 256 },
                { key: "body", kind: "text", label: "Description", max: 20000 },
                { key: "labels", kind: "text", label: "Labels", hint: "One per line, or comma separated.", max: 2000, format: "list" },
                { key: "assignees", kind: "text", label: "Assignees", hint: "GitHub usernames, one per line.", max: 2000, format: "list" }
            ],
            output: ["number", "html_url", "state"],
            run: {
                kind: "request",
                request: { method: "POST", url: `${REPO}/issues`, headers: HEADERS, body: { title: "{{input.title}}", body: "{{input.body}}", labels: "{{input.labels}}", assignees: "{{input.assignees}}" } }
            }
        },
        {
            id: "updateIssue",
            version: 1,
            label: "Update an issue",
            description: "Only the fields filled in change.",
            fields: [
                owner,
                repo,
                number("Issue number"),
                { key: "title", kind: "string", label: "Title", max: 256 },
                { key: "body", kind: "text", label: "Description", max: 20000 },
                state(["open", "closed"]),
                { key: "stateReason", kind: "choice", label: "Reason", options: [{ value: "completed", label: "Completed" }, { value: "not_planned", label: "Not planned" }, { value: "reopened", label: "Reopened" }] },
                { key: "labels", kind: "text", label: "Labels", hint: "Replaces the labels it has.", max: 2000, format: "list" }
            ],
            output: ["number", "html_url", "state"],
            run: {
                kind: "request",
                request: { method: "PATCH", url: `${REPO}/issues/{{input.number}}`, headers: HEADERS, body: { title: "{{input.title}}", body: "{{input.body}}", state: "{{input.state}}", state_reason: "{{input.stateReason}}", labels: "{{input.labels}}" } }
            }
        },
        {
            id: "addLabels",
            version: 1,
            label: "Add labels",
            description: "To an issue or a pull request.",
            fields: [owner, repo, number("Issue or pull request number"), { key: "labels", kind: "text", label: "Labels", required: true, max: 2000, format: "list" }],
            run: { kind: "request", request: { method: "POST", url: `${REPO}/issues/{{input.number}}/labels`, headers: HEADERS, body: { labels: "{{input.labels}}" } } }
        },
        {
            id: "createComment",
            version: 1,
            label: "Comment",
            description: "On an issue or a pull request.",
            fields: [owner, repo, number("Issue or pull request number"), { key: "body", kind: "text", label: "Comment", required: true, max: 20000 }],
            output: ["id", "html_url"],
            run: { kind: "request", request: { method: "POST", url: `${REPO}/issues/{{input.number}}/comments`, headers: HEADERS, body: { body: "{{input.body}}" } } }
        },
        {
            id: "listReleases",
            version: 1,
            label: "List releases",
            fields: [owner, repo],
            idempotent: true,
            run: {
                kind: "request",
                request: { method: "GET", url: `${REPO}/releases`, headers: HEADERS, query: { per_page: "100" } },
                pagination: { kind: "linkHeader", maxPages: 3 }
            }
        },
        {
            id: "getLatestRelease",
            version: 1,
            label: "Get the latest release",
            fields: [owner, repo],
            output: ["tag_name", "name", "body", "html_url", "published_at"],
            idempotent: true,
            run: { kind: "request", request: { method: "GET", url: `${REPO}/releases/latest`, headers: HEADERS } }
        },
        {
            id: "createRelease",
            version: 1,
            label: "Publish a release",
            fields: [
                owner,
                repo,
                { key: "tag", kind: "string", label: "Tag", required: true, max: 250 },
                { key: "target", kind: "string", label: "From branch or commit", hint: "Used when the tag does not exist yet.", max: 250 },
                { key: "name", kind: "string", label: "Title", max: 256 },
                { key: "body", kind: "text", label: "Notes", max: 20000 },
                { key: "draft", kind: "boolean", label: "Draft" },
                { key: "prerelease", kind: "boolean", label: "Pre-release" },
                { key: "generateNotes", kind: "boolean", label: "Write the notes from the changes" }
            ],
            output: ["id", "tag_name", "html_url"],
            run: {
                kind: "request",
                request: {
                    method: "POST",
                    url: `${REPO}/releases`,
                    headers: HEADERS,
                    body: { tag_name: "{{input.tag}}", target_commitish: "{{input.target}}", name: "{{input.name}}", body: "{{input.body}}", draft: "{{input.draft}}", prerelease: "{{input.prerelease}}", generate_release_notes: "{{input.generateNotes}}" }
                }
            }
        }
    ]
};
