/**
 * Automation packages: the manifest format, the pure request renderer and
 * version pinning.
 *
 * Pinned: a manifest that sends anywhere it did not declare, or ships the same
 * action version twice, is refused; a rendered request is https to a declared
 * host with every reference encoded as one URL segment, the credential where
 * the package says, and empty optional values left out; a saved step finds the
 * exact version it was built with after a newer one ships.
 */

import { describe, expect, it } from "vitest";
import * as core from "./index.js";

const ISSUE_V1 = {
    id: "createIssue",
    version: 1,
    label: "Open an issue",
    fields: [
        { key: "owner", kind: "string", label: "Owner", required: true },
        { key: "repo", kind: "string", label: "Repository", required: true },
        { key: "title", kind: "string", label: "Title", required: true },
        { key: "body", kind: "text", label: "Body" },
        { key: "labels", kind: "text", label: "Labels", format: "list" }
    ],
    run: {
        kind: "request",
        request: {
            method: "POST",
            url: "https://api.example.test/repos/{{input.owner}}/{{input.repo}}/issues",
            headers: { accept: "application/json" },
            body: { title: "{{input.title}}", body: "{{input.body}}", labels: "{{input.labels}}" }
        }
    }
};

function manifest(overrides: Record<string, unknown> = {}): core.PackageManifest {
    return core.packageManifestSchema.parse({
        id: "example",
        version: "1.0.0",
        name: "Example",
        icon: "globe",
        category: "developer",
        hosts: ["api.example.test", "*.files.example.test"],
        auth: { kind: "token", in: "header", name: "authorization", prefix: "Bearer " },
        actions: [ISSUE_V1, { ...ISSUE_V1, version: 2, label: "Open an issue (v2)", fields: ISSUE_V1.fields.slice(0, 3) }],
        ...overrides
    });
}

describe("package manifest", () => {
    it("parses a valid manifest and fills its defaults", () => {
        const parsed = manifest();
        expect(parsed.actions).toHaveLength(2);
        expect(parsed.triggers).toEqual([]);
        expect(parsed.actions[0]!.idempotent).toBe(false);
    });

    it("refuses a request to a host the package did not declare", () => {
        const result = core.packageManifestSchema.safeParse({
            ...manifest(),
            actions: [{ ...ISSUE_V1, run: { ...ISSUE_V1.run, request: { ...ISSUE_V1.run.request, url: "https://evil.example.org/x" } } }]
        });
        expect(result.success).toBe(false);
        expect(result.error?.issues[0]?.message).toBe("hostUndeclared");
    });

    it("refuses a URL whose host is a reference", () => {
        const result = core.packageManifestSchema.safeParse({
            ...manifest(),
            actions: [{ ...ISSUE_V1, run: { ...ISSUE_V1.run, request: { ...ISSUE_V1.run.request, url: "https://{{input.owner}}/x" } } }]
        });
        expect(result.success).toBe(false);
    });

    it("refuses the same action version twice", () => {
        const result = core.packageManifestSchema.safeParse({ ...manifest(), actions: [ISSUE_V1, ISSUE_V1] });
        expect(result.error?.issues[0]?.message).toBe("actionVersionTwice");
    });

    it("refuses unreadable fields and a format on a non-text field", () => {
        expect(
            core.packageManifestSchema.safeParse({ ...manifest(), actions: [{ ...ISSUE_V1, fields: [{ key: "Bad Key", kind: "string", label: "x" }] }] }).success
        ).toBe(false);
        expect(
            core.packageManifestSchema.safeParse({ ...manifest(), actions: [{ ...ISSUE_V1, fields: [{ key: "n", kind: "number", label: "n", format: "list" }] }] }).success
        ).toBe(false);
    });

    it("needs hosts for anything but builtin actions, and supports OAuth2", () => {
        expect(core.packageManifestSchema.safeParse({ ...manifest(), hosts: [] }).success).toBe(false);
        const oauth = manifest({
            auth: { kind: "oauth2", authorizeUrl: "https://example.test/oauth/authorize", tokenUrl: "https://example.test/oauth/token", scopes: ["repo"] }
        });
        expect(oauth.auth).toMatchObject({ kind: "oauth2", pkce: true });
        expect(
            core.packageManifestSchema.safeParse({ ...manifest(), auth: { kind: "oauth2", authorizeUrl: "http://example.test/a", tokenUrl: "https://example.test/t" } }).success
        ).toBe(false);
    });
});

describe("version pinning", () => {
    it("finds the exact version a step was saved with, after a newer one ships", () => {
        const parsed = manifest();
        expect(core.pinnedAction(parsed, "createIssue", 1)?.fields).toHaveLength(5);
        expect(core.pinnedAction(parsed, "createIssue", 2)?.fields).toHaveLength(3);
        expect(core.pinnedAction(parsed, "createIssue", 3)).toBeNull();
    });

    it("offers only the newest, not deprecated, version in the picker", () => {
        const parsed = manifest();
        expect(core.latestActions(parsed).map((action) => action.version)).toEqual([2]);
        const deprecated = manifest({ actions: [ISSUE_V1, { ...ISSUE_V1, version: 2, deprecated: true }] });
        expect(core.latestActions(deprecated)).toEqual([]);
    });

    it("stores the package, action and version on the step", () => {
        const config = core.CORE_NODE_CONFIGS["core.package"].parse({ package: "example", action: "createIssue", version: 1 });
        expect(config).toEqual({ package: "example", action: "createIssue", version: 1, connectionId: "", input: {} });
        expect(core.parsePackageActionRef("example/createIssue@1")).toEqual({ package: "example", action: "createIssue", version: 1 });
        expect(core.parsePackageActionRef("../x@1")).toBeNull();
    });
});

describe("request rendering", () => {
    const parsed = manifest();
    const action = core.pinnedAction(parsed, "createIssue", 1)!;
    const request = action.run.kind === "request" ? action.run.request : null!;

    it("fills references from the run, formats lists and drops empty values", () => {
        const input = core.resolvePackageInput(
            action,
            { owner: "{{trigger.owner}}", repo: "site", title: "Down: {{trigger.name}}", body: "", labels: "bug, urgent\nops" },
            { trigger: { owner: "acme", name: "web" } }
        );
        expect(input).toEqual({ owner: "acme", repo: "site", title: "Down: web", labels: ["bug", "urgent", "ops"] });
        const rendered = core.renderPackageRequest(parsed, action, request, input, "secret-token");
        expect(rendered.url).toBe("https://api.example.test/repos/acme/site/issues");
        expect(rendered.headers).toEqual({ accept: "application/json", authorization: "Bearer secret-token" });
        expect(JSON.parse(rendered.body!)).toEqual({ title: "Down: web", labels: ["bug", "urgent", "ops"] });
        expect(rendered.contentType).toBe("application/json");
    });

    it("encodes every reference as one URL segment", () => {
        const rendered = core.renderPackageRequest(parsed, action, request, { owner: "../../admin", repo: "a/b?x=1#y", title: "t" }, null);
        const url = new URL(rendered.url);
        expect(url.hostname).toBe("api.example.test");
        expect(url.pathname).toBe("/repos/..%2F..%2Fadmin/a%2Fb%3Fx%3D1%23y/issues");
        expect(rendered.headers.authorization).toBeUndefined();
    });

    it("keeps a path field's slashes but refuses dot segments", () => {
        const withPath = { ...action, fields: [...action.fields, { key: "path", kind: "string" as const, label: "Path", format: "path" as const }] };
        const input = core.resolvePackageInput(withPath, { owner: "a", repo: "b", title: "t", path: "docs/read me.md" }, {});
        const rendered = core.renderPackageRequest(parsed, withPath, { ...request, url: "https://api.example.test/{{input.path}}" }, input);
        expect(new URL(rendered.url).pathname).toBe("/docs/read%20me.md");
        expect(() => core.resolvePackageInput(withPath, { owner: "a", repo: "b", title: "t", path: "docs/../../x" }, {})).toThrow(core.PackageInputError);
    });

    it("refuses a missing required value after the references are filled", () => {
        expect(() => core.resolvePackageInput(action, { owner: "{{trigger.none}}", repo: "r", title: "t" }, { trigger: {} })).toThrow(core.PackageInputError);
    });

    it("refuses plain http and undeclared hosts", () => {
        expect(() => core.renderPackageRequest(parsed, action, { ...request, url: "http://api.example.test/x" }, {})).toThrow(core.PackageRequestError);
        expect(() => core.renderPackageRequest(parsed, action, { ...request, url: "https://other.test/x" }, {})).toThrow(core.PackageRequestError);
        expect(core.hostAllowed("cdn.files.example.test", parsed.hosts)).toBe(true);
        expect(core.hostAllowed("files.example.test", parsed.hosts)).toBe(false);
        expect(core.hostAllowed("evilfiles.example.test", parsed.hosts)).toBe(false);
    });

    it("places a token in the path, the query or basic auth as declared", () => {
        const path = manifest({ auth: { kind: "token", in: "path" } });
        const rendered = core.renderPackageRequest(path, { fields: [] }, { ...request, method: "GET", url: "https://api.example.test/bot{{credential}}/getMe", body: undefined }, {}, "123:ABC");
        expect(rendered.url).toBe("https://api.example.test/bot123:ABC/getMe");
        expect(rendered.body).toBeNull();
        const query = manifest({ auth: { kind: "token", in: "query", name: "key" } });
        expect(core.renderPackageRequest(query, { fields: [] }, { ...request, url: "https://api.example.test/x" }, {}, "k1").url).toBe("https://api.example.test/x?key=k1");
        const basic = manifest({ auth: { kind: "basic" } });
        expect(core.renderPackageRequest(basic, { fields: [] }, { ...request, url: "https://api.example.test/x" }, {}, "user:pass").headers.authorization).toBe(
            `Basic ${btoa("user:pass")}`
        );
    });

    it("drops a nested object left empty", () => {
        const rendered = core.renderPackageRequest(parsed, { fields: [] }, { ...request, url: "https://api.example.test/x", body: { content: "hi", reference: { id: "{{input.missing}}" } } }, {});
        expect(JSON.parse(rendered.body!)).toEqual({ content: "hi" });
    });
});

describe("responses and pages", () => {
    it("picks a part of the body, and reads a failure a service answers with 200", () => {
        expect(core.readPackageResponse({ pick: "result.id" }, { ok: true, result: { id: 7 } })).toEqual({ ok: true, value: 7 });
        expect(
            core.readPackageResponse({ pick: "", errorWhen: { path: "ok", equals: false, messagePath: "error" } }, { ok: false, error: "channel_not_found" })
        ).toEqual({ ok: false, message: "channel_not_found" });
    });

    it("reads the next page from a Link header", () => {
        expect(
            core.nextLink('<https://api.example.test/x?page=2>; rel="next", <https://api.example.test/x?page=5>; rel="last"')
        ).toBe("https://api.example.test/x?page=2");
        expect(core.nextLink('<https://api.example.test/x?page=5>; rel="last"')).toBeNull();
        expect(core.nextLink(null)).toBeNull();
    });
});
