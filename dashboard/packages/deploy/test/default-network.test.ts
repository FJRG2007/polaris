/**
 * The range a project's own network is given on another server whose engine has
 * none left, run for real in a shell against a stand-in `docker` that answers the
 * way the engine does.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import { defaultNetworkScript } from "../src/networks.js";
import { usesDefaultNetwork, type ComposeSpec } from "../src/compose-spec.js";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const folder = mkdtempSync(join(tmpdir(), "default-network-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** Run the statements; `has` is what inspecting the network prints, when it exists. */
function run(engine: { has?: string; full?: boolean; taken?: number; down?: boolean }) {
    const file = join(folder, "network.yml");
    const calls = join(folder, "calls");
    rmSync(file, { force: true });
    writeFileSync(calls, "");
    writeFileSync(
        join(folder, "docker"),
        `#!/bin/sh
echo "$*" >> "$CALLS"
case "$*" in
  "network inspect"*) [ -n "$HAS" ] || exit 1; echo "$HAS";;
  "network create --subnet"*) [ "$(grep -c -- --subnet "$CALLS")" -gt "$TAKEN" ] || { echo "overlaps" >&2; exit 1; };;
  "network create"*) [ -z "$DOWN" ] || { echo "cannot connect" >&2; exit 1; }
    [ -z "$FULL" ] || { echo "all predefined address pools have been fully subnetted" >&2; exit 1; };;
esac
`,
        { mode: 0o755 }
    );
    const script = [
        "set -e",
        ...defaultNetworkScript("polaris-scan", file),
        'for arg in up ${polaris_net:+-f "$polaris_net"} end; do echo "[$arg]"; done'
    ].join("; ");
    const said = spawnSync("sh", ["-c", script], {
        encoding: "utf8",
        env: {
            ...process.env,
            PATH: `${folder}:${process.env.PATH}`,
            CALLS: calls,
            HAS: engine.has ?? "",
            FULL: engine.full ? "1" : "",
            DOWN: engine.down ? "1" : "",
            TAKEN: String(engine.taken ?? 0)
        }
    });
    return {
        code: said.status,
        args: said.stdout.trim().split("\n"),
        file,
        written: existsSync(file) ? readFileSync(file, "utf8") : null,
        calls: readFileSync(calls, "utf8").trim().split("\n")
    };
}

describe("a project's own network", () => {
    it("is left to compose while the engine has ranges to give, and leaves nothing behind", () => {
        const done = run({});
        expect(done).toMatchObject({ code: 0, written: null, args: ["[up]", "[end]"] });
        expect(done.calls.at(-1)).toMatch(/^network rm polaris-range-probe-/);
    });

    it("gets a range of its own once the engine has none, past the ones in use", () => {
        const done = run({ full: true, taken: 2 });
        expect(done.code).toBe(0);
        expect(done.args).toEqual(["[up]", "[-f]", `[${done.file}]`, "[end]"]);
        expect(done.written).toMatch(
            /^networks:\n {2}default:\n {4}labels:\n {6}- "polaris\.network=default"\n {4}ipam:\n {6}config:\n {8}- subnet: "10\.\d+\.\d+\.0\/24"\n$/
        );
        expect(done.calls.at(-1)).toMatch(/^network rm polaris-range-probe-/);
    });

    it("keeps the range it was given, so compose never replaces it under a container", () => {
        const done = run({ has: "default 10.214.9.0/24 " });
        expect(done.written).toContain('subnet: "10.214.9.0/24"');
        expect(done.calls).toHaveLength(1);
    });

    it("leaves alone a network compose made by itself", () => {
        expect(run({ has: " 172.21.0.0/16 ", full: true })).toMatchObject({
            code: 0,
            written: null
        });
    });

    it("leaves any other failure to compose, which says what it is", () => {
        expect(run({ down: true })).toMatchObject({ code: 0, written: null });
    });

    it("is only made for a service that joins it", () => {
        const spec = (service: object) => ({ services: [service] }) as unknown as ComposeSpec;
        expect(usesDefaultNetwork(spec({ networks: [] }))).toBe(true);
        expect(usesDefaultNetwork(spec({ networks: ["default", "hub"] }))).toBe(true);
        expect(usesDefaultNetwork(spec({ networks: ["hub"] }))).toBe(false);
        expect(usesDefaultNetwork(spec({ networks: [], networkMode: "service:a" }))).toBe(false);
    });
});
