/**
 * What a Code environment may hold: exact public host names only, variable
 * names that are identifiers and not Polaris's own, `.env` text read the way
 * Claude Code on the web reads it (and written back to the same values), a
 * setup script within its size and line limits with no control characters,
 * and secrets merged as changes within their ceiling.
 */

import { describe, expect, it } from "vitest";
import * as schema from "@/lib/agents/environments/schema";

describe("allowed hosts", () => {
    it("takes an exact public host name, normalized", () => {
        expect(schema.hostProblem("api.example.com")).toBeNull();
        expect(schema.hostProblem(" API.Example.COM. ")).toBeNull();
        expect(schema.normalizeHost(" API.Example.COM. ")).toBe("api.example.com");
        expect(schema.hostProblem("a-b.c-d.example.co.uk")).toBeNull();
    });

    it("refuses wildcards, addresses, ports, schemes, paths and private names", () => {
        expect(schema.hostProblem("*.example.com")).toBe("hostWildcard");
        expect(schema.hostProblem("10.0.0.1")).toBe("hostAddress");
        expect(schema.hostProblem("169.254.169.254")).toBe("hostAddress");
        expect(schema.hostProblem("::1")).toBe("hostAddress");
        expect(schema.hostProblem("example.com:8080")).toBe("hostShape");
        expect(schema.hostProblem("https://example.com")).not.toBeNull();
        expect(schema.hostProblem("example.com/path")).toBe("hostShape");
        expect(schema.hostProblem("localhost")).toBe("hostInternal");
        expect(schema.hostProblem("db.internal")).toBe("hostInternal");
        expect(schema.hostProblem("printer.local")).toBe("hostInternal");
        expect(schema.hostProblem("intranet")).toBe("hostShape");
        expect(schema.hostProblem("1.2.3")).toBe("hostAddress");
        expect(schema.hostProblem("-bad.example.com")).toBe("hostShape");
        expect(schema.hostProblem(`${"a".repeat(64)}.com`)).toBe("hostShape");
        expect(schema.hostProblem(`${"a.".repeat(130)}com`)).toBe("tooLong");
        expect(schema.hostProblem("")).toBe("required");
    });
});

describe("variable names", () => {
    it("takes identifiers and refuses Polaris's own names", () => {
        expect(schema.variableNameProblem("NODE_ENV")).toBeNull();
        expect(schema.variableNameProblem("_private1")).toBeNull();
        expect(schema.variableNameProblem("1ABC")).toBe("nameShape");
        expect(schema.variableNameProblem("A-B")).toBe("nameShape");
        expect(schema.variableNameProblem("A B")).toBe("nameShape");
        for (const name of ["POLARIS_HOME", "polaris_x", "HTTPS_PROXY", "https_proxy", "NO_PROXY", "PATH", "HOME", "GIT_AUTH_HEADER", "NODE_USE_ENV_PROXY"]) {
            expect(schema.variableNameProblem(name)).toBe("reserved");
        }
        expect(schema.variableNameProblem("X".repeat(129))).toBe("tooLong");
    });
});

describe(".env text", () => {
    it("reads comments, export, quotes, multiline values and an unquoted comment", () => {
        const { variables, issues } = schema.parseEnvText(
            [
                "# a comment",
                "NODE_ENV=development",
                "export LOG_LEVEL=debug",
                "URL=postgres://localhost:5432/app # the database",
                'QUOTED="a # not a comment"',
                "SINGLE='raw \\n stays'",
                'MULTI="line one',
                'line two"',
                'ESCAPED="tab\\there \\"q\\""',
                "EMPTY=",
                ""
            ].join("\r\n")
        );
        expect(issues).toEqual([]);
        expect(variables).toEqual({
            NODE_ENV: "development",
            LOG_LEVEL: "debug",
            URL: "postgres://localhost:5432/app",
            QUOTED: "a # not a comment",
            SINGLE: "raw \\n stays",
            MULTI: "line one\nline two",
            ESCAPED: 'tab\there "q"',
            EMPTY: ""
        });
    });

    it("says which line is wrong and keeps reading", () => {
        const { variables, issues } = schema.parseEnvText("GOOD=1\nnot a line\nA=1\nA=2\nPOLARIS_X=1\nOPEN=\"never closed\nB=\u0007");
        expect(variables).toEqual({ GOOD: "1", A: "1" });
        expect(issues).toEqual([
            { field: "variables", at: "2", problem: "line" },
            { field: "variables", at: "A", problem: "duplicate" },
            { field: "variables", at: "POLARIS_X", problem: "reserved" },
            { field: "variables", at: "6", problem: "unclosed" }
        ]);
    });

    it("refuses a control character in a value", () => {
        expect(schema.parseEnvText("A=x\u0001y").issues).toEqual([{ field: "variables", at: "A", problem: "control" }]);
    });

    it("writes back text that reads to the same values", () => {
        const values = {
            PLAIN: "value",
            SPACES: " padded ",
            HASH: "a#b c",
            MULTI: "one\ntwo",
            TAB: "a\tb",
            QUOTES: 'say "hi" \\ back',
            EMPTY: ""
        };
        const text = schema.formatEnvText(values);
        expect(schema.parseEnvText(text)).toEqual({ variables: values, issues: [] });
    });

    it("caps how many variables one environment holds", () => {
        const text = Array.from({ length: schema.VARIABLES_MOST + 1 }, (_, i) => `V${i}=1`).join("\n");
        expect(schema.parseEnvText(text).issues).toContainEqual({ field: "variables", problem: "tooMany" });
    });
});

describe("setup script", () => {
    it("takes text with line breaks and tabs, within its limits", () => {
        expect(schema.setupScriptProblem("#!/bin/bash\n\tapt-get install -y jq\n")).toBeNull();
        expect(schema.setupScriptProblem("x".repeat(schema.SETUP_SCRIPT_BYTES + 1))).toBe("tooLong");
        expect(schema.setupScriptProblem("echo\n".repeat(schema.SETUP_SCRIPT_LINES))).toBe("tooMany");
        expect(schema.setupScriptProblem("echo \u001b[31m")).toBe("control");
        expect(schema.setupScriptProblem("echo \u0000")).toBe("control");
        // Bytes, not characters: a script of multi-byte text is measured as stored.
        expect(schema.setupScriptProblem("é".repeat(schema.SETUP_SCRIPT_BYTES / 2 + 1))).toBe("tooLong");
    });
});

describe("a whole environment", () => {
    const base = { name: "Backend", networkAccess: "limited" as const };

    it("is checked whole, every problem listed", () => {
        const checked = schema.validateEnvironment({
            ...base,
            name: "  ",
            allowedHosts: ["ok.example.com", "*.bad.com", "ok.example.com", "10.0.0.1"],
            variables: "BAD LINE",
            secrets: { set: { "1X": "v", EMPTY: "" }, remove: [] },
            setupScript: "\u0007",
            repositories: ["owner/name", "not a repo", "../x"]
        });
        expect(checked.ok).toBe(false);
        if (checked.ok) return;
        expect(checked.issues).toEqual(
            expect.arrayContaining([
                { field: "name", problem: "required" },
                { field: "allowedHosts", at: "*.bad.com", problem: "hostWildcard" },
                { field: "allowedHosts", at: "ok.example.com", problem: "duplicate" },
                { field: "allowedHosts", at: "10.0.0.1", problem: "hostAddress" },
                { field: "variables", at: "1", problem: "line" },
                { field: "secrets", at: "1X", problem: "nameShape" },
                { field: "secrets", at: "EMPTY", problem: "required" },
                { field: "setupScript", problem: "control" },
                { field: "repositories", at: "not a repo", problem: "repoShape" },
                { field: "repositories", at: "../x", problem: "repoShape" }
            ])
        );
    });

    it("comes out normalized when it is valid", () => {
        const checked = schema.validateEnvironment({
            ...base,
            allowedHosts: ["API.Example.com", ""],
            variables: "A=1",
            secrets: { set: { TOKEN: "s3cret\r\nline" }, remove: ["OLD", "bad name"] },
            setupScript: "echo hi\r\n",
            repositories: ["Owner/Name", "owner/name"]
        });
        expect(checked).toEqual({
            ok: true,
            value: expect.objectContaining({
                name: "Backend",
                scope: "personal",
                allowedHosts: ["api.example.com"],
                allowPackageManagers: true,
                allowMcpServers: true,
                variables: { A: "1" },
                secretChanges: { set: { TOKEN: "s3cret\nline" }, remove: ["OLD"] },
                setupScript: "echo hi\n",
                repositories: ["owner/name"]
            })
        });
    });

    it("refuses a secret named like a variable, and anything it does not know", () => {
        const clash = schema.validateEnvironment({ ...base, variables: "TOKEN=1", secrets: { set: { TOKEN: "x" }, remove: [] } });
        expect(clash.ok).toBe(false);
        expect(schema.validateEnvironment({ ...base, unknown: true }).ok).toBe(false);
        expect(schema.validateEnvironment({ ...base, networkAccess: "wide-open" }).ok).toBe(false);
    });

    it("defaults to Limited with package managers, as Claude Code on the web does", () => {
        const checked = schema.validateEnvironment({ name: "x" });
        expect(checked.ok && checked.value.networkAccess).toBe("limited");
        expect(checked.ok && checked.value.allowPackageManagers).toBe(true);
    });
});

describe("secrets as changes", () => {
    it("removes, then sets, and holds the ceiling", () => {
        expect(schema.mergeSecrets({ A: "1", B: "2" }, { set: { B: "3", C: "4" }, remove: ["A"] })).toEqual({ B: "3", C: "4" });
        const many = Object.fromEntries(Array.from({ length: schema.SECRETS_MOST + 1 }, (_, i) => [`S${i}`, "x"]));
        expect(schema.mergeSecrets({}, { set: many, remove: [] })).toBeNull();
        expect(schema.mergeSecrets({}, { set: { BIG: "x".repeat(schema.SECRETS_BYTES_MOST) }, remove: [] })).toBeNull();
    });
});
