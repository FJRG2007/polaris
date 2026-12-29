/** The command before a deploy: where it runs, and that a release never starts
 *  unless it ended well. */

import { expect, it, vi } from "vitest";
import { SwarmRuntime } from "../src/runtime/swarm.js";
import { ComposeRuntime } from "../src/runtime/compose.js";
import { forCompose, renderComposeYaml, type ComposeSpec } from "../src/compose-spec.js";
import { preDeploySpec, runPreDeploy } from "../src/runtime/pre-deploy.js";
import type { AppDeployPlan, RuntimeContext } from "../src/runtime/driver.js";

function plan(extra: Partial<AppDeployPlan> = {}): AppDeployPlan {
    return {
        ref: { name: "shop-web-1a2b", project: "polaris-1a2b" },
        build: { method: "image", name: "web", contextPath: ".", imageRef: "nginx:alpine" },
        env: { DATABASE_URL: "postgres://db" },
        replicas: 3,
        volumes: [{ mountPath: "/data", source: "data", kind: "volume" }],
        domains: [{ hostname: "shop.example.test", certResolver: "none" }],
        expose: { host: 3001, container: 80 },
        preDeploy: "npm run migrate && echo $HOME",
        ...extra
    } as unknown as AppDeployPlan;
}

function context(states: unknown[]) {
    const ops: string[] = [];
    let call = 0;
    const ports = {
        pull: async () => undefined,
        hasImage: async () => true,
        inspectImage: async () => [80],
        composeUp: async (spec: ComposeSpec) => void ops.push(`up ${spec.project}`),
        stackUp: async (spec: ComposeSpec) => void ops.push(`stack ${spec.project}`),
        composeDown: async (project: string) => void ops.push(`down ${project}`),
        logs: async (_: string, onData: (chunk: Buffer) => void) => onData(Buffer.from("migrated\n")),
        inspect: async () => {
            const state = states[Math.min(call++, states.length - 1)];
            if (state instanceof Error) throw state;
            return state;
        }
    };
    let log = "";
    const ctx = {
        ports,
        target: { id: "local", kind: "local", engine: "compose", proxyNetwork: "polaris" },
        log: (chunk: Buffer) => void (log += chunk.toString())
    } as unknown as RuntimeContext;
    return { ctx, ops, log: () => log };
}

const ended = (code: number) => ({ RestartCount: 0, State: { Status: "exited", ExitCode: code } });
const running = { RestartCount: 0, State: { Status: "running" } };
const now = async () => undefined;

it("runs beside the service without its files, ports or names", () => {
    const spec = preDeploySpec(plan(), "shop:1", "polaris");
    const [only, ...others] = spec.services;
    expect(others).toEqual([]);
    expect(only).toMatchObject({
        image: "shop:1",
        env: { DATABASE_URL: "postgres://db" },
        ports: [],
        volumes: [],
        labels: {},
        restart: "no",
        networks: ["polaris"]
    });
    // The variable is the container's to read, not compose's.
    expect(renderComposeYaml(forCompose(spec))).toContain("npm run migrate && echo $$HOME");
    // The same one for every release, so the next deploy clears what this one left.
    const beside = plan({ alias: "shop-web-1a2b", ref: { name: "shop-web-9", project: "polaris-9" } });
    expect(preDeploySpec(beside, "shop:2", "polaris").project).toBe(spec.project);
});

it("lets the release start once it ends well, and clears up", async () => {
    const { ctx, ops, log } = context([running, ended(0)]);
    expect(await runPreDeploy(ctx, plan(), "shop:1", now)).toBeNull();
    expect(ops.map((op) => op.split(" ")[0])).toEqual(["down", "up", "down"]);
    expect(log()).toContain("migrated");
});

it("says why the release was not started", async () => {
    expect(await runPreDeploy(context([ended(3)]).ctx, plan(), "shop:1", now)).toContain("exit code 3");
    const gone = context([new Error("the connection was closed")]);
    expect(await runPreDeploy(gone.ctx, plan(), "shop:1", now)).toContain("could not be followed");
    expect(gone.ops.at(-1)).toMatch(/^down/);
});

it("does not run again for a release that already served", async () => {
    const { ctx, ops } = context([ended(0)]);
    const back = plan();
    const build = { ...back.build, rollbackImage: "polaris-release/shop:1" };
    expect(await runPreDeploy(ctx, { ...back, build }, "shop:1", now)).toBeNull();
    expect(ops).toEqual([]);
});

it.each([
    ["compose", () => new ComposeRuntime()],
    ["swarm", () => new SwarmRuntime()]
] as const)("never starts a %s release after it fails", async (_, runtime) => {
    const { ctx, ops } = context([ended(1)]);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await runtime().deployApplication(plan(), ctx);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("exit code 1") });
    expect(ops.join()).not.toContain("polaris-1a2b");
});
