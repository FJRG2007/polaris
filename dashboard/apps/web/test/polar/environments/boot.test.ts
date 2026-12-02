/**
 * An environment as a session's container is started with it.
 *
 * - Values: single-line ones as themselves; one with a line break or a tab
 *   base64 in `POLARIS_ENV_FILES` (the daemon refuses any control character),
 *   exported back to the exact value by the boot - run here in a real shell.
 *   `guardEnv` passes the composition and names the variable, never the
 *   value, when something raw slips through.
 * - Setup: the environment's script runs after the checkout and before the
 *   repository's, once per script (its digest marks it done), and a failure
 *   stops the agent and is reported - run in a real shell too.
 * - Network: a restricted session is on the sealed network alone, its proxy on
 *   that and the ordinary one; it is refused where the seal cannot be made.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { environmentBoot, environmentEnv, environmentValues } from "@/lib/agents/environments/apply";
import type { BootEnvironment } from "@/lib/agents/environments/store";
import * as commands from "@/lib/agents/session-commands";
import { egressRefusal, guardEnv } from "@/lib/agents/session-runtime";
import { containerNetworks, egressService } from "@/lib/agents/session-container";
import { sealedNetwork, sessionNetwork } from "@/lib/agents/session-network";

const SESSION = "00000000-0000-4000-8000-0000000e0001";

const environment = (over: Partial<BootEnvironment> = {}): BootEnvironment => ({
    id: "00000000-0000-4000-8000-0000000e0002",
    name: "Backend",
    networkAccess: "limited",
    allowedHosts: ["api.example.com"],
    allowPackageManagers: false,
    allowMcpServers: false,
    variables: { NODE_ENV: "development", BANNER: "one\ntwo" },
    secrets: { API_TOKEN: "s3cret", PEM: "-----BEGIN-----\nabc\n\tdef\n-----END-----" },
    networkSecrets: [],
    setupScript: "echo prepared\n",
    mcpUrls: [],
    ...over
});

const context = { baseUrl: "https://polaris.example.org", cli: "claude", install: null, agentEnv: {} };

describe("an environment's values", () => {
    it("go in as themselves when single-line, and as files otherwise", () => {
        const { plain, files } = environmentValues(environment());
        expect(plain).toEqual({ NODE_ENV: "development", API_TOKEN: "s3cret" });
        const pairs = Object.fromEntries(files.split(" ").map((pair) => [pair.split("=")[0], pair.slice(pair.indexOf("=") + 1)]));
        expect(Object.keys(pairs).sort()).toEqual(["BANNER", "PEM"]);
        expect(Buffer.from(pairs.PEM!, "base64").toString("utf8")).toBe("-----BEGIN-----\nabc\n\tdef\n-----END-----");
    });

    it("pass the guard together, and a raw multiline value is named, not shown", () => {
        const env = environmentEnv(environmentBoot(environment(), context));
        expect(() => guardEnv(env)).not.toThrow();
        expect(env.POLARIS_ENV_NAME).toBe("Backend");
        expect(env.POLARIS_ENV_SETUP).toBe(Buffer.from("echo prepared\n").toString("base64"));
        let said = "";
        try {
            guardEnv({ SECRET_PEM: "top\nsecret-value" });
        } catch (error) {
            said = (error as Error).message;
        }
        expect(said).toContain("SECRET_PEM");
        expect(said).not.toContain("secret-value");
    });

    it("are nothing at all for a session without an environment", () => {
        expect(environmentBoot(null, context)).toBeNull();
        expect(environmentEnv(null)).toEqual({ POLARIS_ENV_FILES: "", POLARIS_ENV_SETUP: "", POLARIS_ENV_NAME: "" });
    });

    it("come back out of the boot exactly, in a real shell", () => {
        const { files } = environmentValues(environment());
        const run = spawnSync("sh", ["-c", [...commands.ENVIRONMENT_EXPORT, 'printf "%s|" "$BANNER" "$PEM"'].join("\n")], {
            env: { PATH: process.env.PATH ?? "", POLARIS_ENV_FILES: `${files} 9BAD=eA== BAD-NAME=eA==` },
            encoding: "utf8"
        });
        expect(run.status).toBe(0);
        expect(run.stdout).toBe("one\ntwo|-----BEGIN-----\nabc\n\tdef\n-----END-----|");
    });
});

describe("the environment's setup script", () => {
    const stateWith = (script: string) => {
        const dir = mkdtempSync(join(tmpdir(), "polaris-env-setup-"));
        writeFileSync(join(dir, "hook.sh"), 'cat > "$POLARIS_STATE_DIR/reported.json"\n');
        return {
            dir,
            env: {
                PATH: process.env.PATH ?? "",
                POLARIS_STATE_DIR: dir,
                POLARIS_WORKDIR: dir,
                POLARIS_ENV_NAME: "Backend",
                POLARIS_ENV_SETUP: Buffer.from(script).toString("base64")
            }
        };
    };
    const run = (env: Record<string, string>) =>
        spawnSync("sh", ["-c", [...commands.ENVIRONMENT_SETUP, "echo agent-would-start"].join("\n")], {
            env,
            encoding: "utf8",
            input: ""
        });

    it("runs once per script, and again when the script changes", () => {
        const { dir, env } = stateWith('echo ran >> "$POLARIS_STATE_DIR/count"\n');
        expect(run(env).stdout).toContain("agent-would-start");
        expect(run(env).stdout).toContain("agent-would-start");
        expect(readFileSync(join(dir, "count"), "utf8")).toBe("ran\n");
        run({ ...env, POLARIS_ENV_SETUP: Buffer.from('echo again >> "$POLARIS_STATE_DIR/count"\n').toString("base64") });
        expect(readFileSync(join(dir, "count"), "utf8")).toBe("ran\nagain\n");
    });

    it("stops the agent when it fails, and reports it", () => {
        const { dir, env } = stateWith("exit 3\n");
        const result = run(env);
        expect(result.stdout).toContain("failed with status 3");
        expect(result.stdout).not.toContain("agent-would-start");
        expect(existsSync(join(dir, "env-setup-done"))).toBe(false);
        expect(JSON.parse(readFileSync(join(dir, "reported.json"), "utf8"))).toEqual({
            hook_event_name: "StopFailure",
            error: expect.stringContaining("status 3")
        });
    });

    it("never sees the clone credential", () => {
        const { dir, env } = stateWith('printf %s "${GIT_AUTH_HEADER:-none}" > "$POLARIS_STATE_DIR/saw"\n');
        run({ ...env, GIT_AUTH_HEADER: "Authorization: secret" });
        expect(readFileSync(join(dir, "saw"), "utf8")).toBe("none");
    });

    it("runs after the checkout and before the repository's own setup and the agent", () => {
        const setup = commands.SESSION_SETUP;
        const exported = setup.indexOf(commands.ENVIRONMENT_EXPORT.join("\n"));
        const environmentScript = setup.indexOf(commands.ENVIRONMENT_SETUP.join("\n"));
        const repoScript = setup.indexOf(commands.REPO_SETUP.join("\n"));
        expect(exported).toBeGreaterThan(-1);
        expect(environmentScript).toBeGreaterThan(setup.indexOf("git clone"));
        expect(environmentScript).toBeGreaterThan(exported);
        expect(repoScript).toBeGreaterThan(environmentScript);
        // A window opened later exports them too, since it starts from tmux's environment.
        expect(commands.AGENT_ENV_SCRUB.join("\n")).toContain("POLARIS_ENV_FILES");
    });
});

describe("a restricted session's networks", () => {
    const policy = { exact: ["github.com"], suffixes: [], trusted: ["polaris.example.org:443"] };

    it("put the session on the sealed network alone, and its proxy on both", () => {
        const layout = containerNetworks({ id: SESSION }, policy, [sessionNetwork(SESSION)]);
        expect(layout.session).toEqual([sealedNetwork(SESSION)]);
        expect(layout.proxy).toEqual([sealedNetwork(SESSION), sessionNetwork(SESSION)]);
        expect(sealedNetwork(SESSION)).toMatch(/^polaris-net-i[a-f0-9]{10}$/);
        expect(containerNetworks({ id: SESSION }, null, ["x"])).toEqual({ session: ["x"], proxy: null, project: ["x"] });
    });

    it("start the proxy from the session image, under a name the daemon accepts", () => {
        const service = egressService({ id: SESSION }, "node:24", "missing", policy, ["a", "b"]);
        expect(service.name).toBe(commands.egressServiceName(SESSION));
        expect(service.name.length).toBeLessThanOrEqual(63);
        expect(service.command?.join(" ")).toContain("node /tmp/polaris-egress.js");
        expect(JSON.parse(Buffer.from(service.env.POLARIS_EGRESS_POLICY!, "base64").toString())).toEqual(policy);
        expect(service.ports).toEqual([]);
    });

    it("are refused, never started open, where the seal cannot be made", () => {
        expect(egressRefusal(null, { privateNetworks: true, sealedNetworks: true })).toBeNull();
        expect(egressRefusal("00000000-0000-4000-8000-0000000e0003", { privateNetworks: true, sealedNetworks: true })).toMatch(/only this Polaris/);
        expect(egressRefusal(null, { privateNetworks: true, sealedNetworks: false })).toMatch(/cannot enforce/);
        expect(egressRefusal(null, { privateNetworks: false })).toMatch(/cannot enforce/);
    });

    it("a restricted environment always yields a policy, a full one none", () => {
        expect(environmentBoot(environment({ networkAccess: "none" }), context)?.policy).not.toBeNull();
        expect(environmentBoot(environment({ networkAccess: "unrestricted" }), context)?.policy).toBeNull();
    });
});
