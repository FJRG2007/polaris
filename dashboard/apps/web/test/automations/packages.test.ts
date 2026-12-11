/**
 * Automation packages on the server: every built-in manifest parses, the
 * picker's search pages through them, and a code action's only way out of the
 * sandbox is the `http` helper the host answers - capped, refused in words, and
 * absent for an ordinary Code step.
 */

import * as core from "@polaris/core";
import { describe, expect, it } from "vitest";
import { runCode, SandboxHttpRefusal, type CodeResult } from "@/lib/automations/code-sandbox";
import { BUILTIN_PACKAGES, loadPackages, searchPackageActions } from "@/lib/automations/packages/registry";

function ok(result: CodeResult): unknown[] {
    if (!result.ok) throw new Error(`expected ok, got ${result.kind}: ${result.message}`);
    return result.items;
}

const LIMITS = { timeMs: 5_000, memoryBytes: 32 * 1024 * 1024, outputBytes: 64 * 1024 };

describe("built-in packages", () => {
    it("all parse, with unique ids", () => {
        const loaded = loadPackages(BUILTIN_PACKAGES);
        expect([...loaded.keys()]).toEqual(BUILTIN_PACKAGES.map((manifest) => manifest.id));
    });

    it("search pages through the newest actions and reads a pinned one back", () => {
        const first = searchPackageActions({ query: "", limit: 5 });
        expect(first.items).toHaveLength(5);
        expect(first.next).toBe("5");
        const second = searchPackageActions({ cursor: first.next, limit: 5 });
        expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
        const github = searchPackageActions({ query: "github issue" });
        expect(github.items.map((item) => item.action)).toContain("createIssue");
        expect(searchPackageActions({ ids: ["github/createIssue@1"] }).items[0]).toMatchObject({
            package: "github",
            version: 1,
            connectionKinds: ["token"]
        });
        expect(searchPackageActions({ ids: ["github/createIssue@99"] }).items).toEqual([]);
    });

    it("every request action's fields cover the references its templates make", () => {
        for (const manifest of loadPackages(BUILTIN_PACKAGES).values())
            for (const action of manifest.actions) {
                if (action.run.kind !== "request") continue;
                const keys = new Set(action.fields.map((field) => field.key));
                const text = JSON.stringify(action.run.request);
                for (const reference of core.automationReferencesIn(text))
                    if (reference.startsWith("input.")) expect(keys, `${manifest.id}.${action.id}`).toContain(reference.slice(6));
            }
    });
});

describe("sandbox http bridge", () => {
    it("is not there for an ordinary Code step", async () => {
        expect(ok(await runCode("return [typeof http];", [], LIMITS))).toEqual(["undefined"]);
    });

    it("hands requests to the host and the answers back", async () => {
        const seen: unknown[] = [];
        const result = await runCode(
            "const a = await http({ url: 'https://api.example.test/a' });\nconst b = await http({ url: 'https://api.example.test/b' });\nreturn [a.body.n + b.body.n];",
            [],
            LIMITS,
            {
                httpMost: 5,
                http: async (request) => {
                    seen.push(request);
                    return { status: 200, body: { n: seen.length } };
                }
            }
        );
        expect(ok(result)).toEqual([3]);
        expect(seen).toEqual([{ url: "https://api.example.test/a" }, { url: "https://api.example.test/b" }]);
    });

    it("gives the code the host's refusal as an error it can catch", async () => {
        const result = await runCode(
            "try { await http({ url: 'https://elsewhere.test' }); } catch (error) { return [error.message]; }",
            [],
            LIMITS,
            {
                httpMost: 5,
                http: async () => {
                    throw new SandboxHttpRefusal("Requests may only go to api.example.test over https.");
                }
            }
        );
        expect(ok(result)).toEqual(["Requests may only go to api.example.test over https."]);
    });

    it("never shows a host failure's own message", async () => {
        const result = await runCode(
            "try { await http({}); } catch (error) { return [error.message]; }",
            [],
            LIMITS,
            {
                httpMost: 5,
                http: async () => {
                    throw new Error("connect ECONNREFUSED 10.0.0.5:5432");
                }
            }
        );
        expect(ok(result)).toEqual(["The request failed."]);
    });

    it("caps the requests one run may make", async () => {
        let calls = 0;
        const result = await runCode(
            "const out = [];\nfor (let i = 0; i < 5; i++) { try { await http({ i }); out.push('ok'); } catch (error) { out.push(error.message); } }\nreturn out;",
            [],
            LIMITS,
            {
                httpMost: 2,
                http: async () => {
                    calls++;
                    return { status: 200 };
                }
            }
        );
        expect(ok(result)).toEqual(["ok", "ok", "Too many requests in one run.", "Too many requests in one run.", "Too many requests in one run."]);
        expect(calls).toBe(2);
    });

    it("still ends a run past its time limit while it waits on the host", async () => {
        const result = await runCode("await http({}); return [1];", [], { ...LIMITS, timeMs: 300 }, {
            httpMost: 1,
            http: () => new Promise(() => undefined)
        });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.kind).toBe("timeout");
    });
});
