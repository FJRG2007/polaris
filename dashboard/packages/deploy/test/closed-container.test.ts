/** A container that writes only where it is told, and an image that runs as root
 *  refused before anything of it runs. */

import { expect, it, vi } from "vitest";
import { SwarmRuntime } from "../src/runtime/swarm.js";
import { runsAsRoot } from "../src/runtime/root-image.js";
import { ComposeRuntime } from "../src/runtime/compose.js";
import { appComposeSpec, renderComposeYaml } from "../src/compose-spec.js";
import type { AppDeployPlan, RuntimeContext } from "../src/runtime/driver.js";

function plan(extra: Partial<AppDeployPlan> = {}): AppDeployPlan {
    return {
        ref: { name: "shop-web-1a2b", project: "polaris-1a2b" },
        build: { method: "image", name: "web", contextPath: ".", imageRef: "nginx:alpine" },
        env: {},
        replicas: 1,
        volumes: [{ mountPath: "/data", source: "data", kind: "volume" }],
        domains: [],
        ...extra
    } as unknown as AppDeployPlan;
}

function context(imageUser?: () => Promise<string | null>) {
    const started: string[] = [];
    const ports = {
        pull: async () => undefined,
        tag: async () => undefined,
        hasImage: async () => true,
        inspectImage: async () => [80],
        ...(imageUser ? { imageUser } : {}),
        composeUp: async () => void started.push("compose"),
        stackUp: async () => void started.push("stack"),
        composeDown: async () => undefined,
        logs: async () => undefined,
        inspect: async () => ({ RestartCount: 0, State: { Status: "exited", ExitCode: 1 } })
    };
    const ctx = {
        ports,
        target: { id: "local", kind: "local", engine: "compose", proxyNetwork: "polaris" },
        log: () => undefined
    } as unknown as RuntimeContext;
    return { ctx, started };
}

it("keeps the files read-only and its temporary folders in memory", () => {
    const closed = plan({ readOnly: { tmpfs: ["/tmp", "/run", "/data", "/tmp"] } });
    const yaml = renderComposeYaml(appComposeSpec(closed, "shop:1", "polaris"), "/v", "/m");
    expect(yaml).toContain("    read_only: true\n");
    expect(yaml.split('      - type: tmpfs\n        target: "/tmp"\n')).toHaveLength(2);
    // A folder that is a volume stays the volume it is.
    expect(yaml).not.toContain('target: "/data"');
    expect(yaml).toContain('- "data:/data"');
    const open = renderComposeYaml(appComposeSpec(plan(), "shop:1", "polaris"), "/v", "/m");
    expect(open).not.toMatch(/read_only|tmpfs/);
});

it("knows root by every name it goes by", () => {
    for (const user of ["", "root", "0", "0:0", "root:node", "00", ":1000"])
        expect(runsAsRoot(user), user).toBe(true);
    for (const user of ["node", "1000", "1000:0", "nonroot"])
        expect(runsAsRoot(user), user).toBe(false);
});

it.each([
    ["compose", new ComposeRuntime()],
    ["swarm", new SwarmRuntime()]
])("starts nothing of a root image on %s, the command before it included", async (_, runtime) => {
    const asked = plan({ refuseRoot: true, preDeploy: "npm run migrate" });
    const root = context(async () => "");
    const refused = await runtime.deployApplication(asked, root.ctx);
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining("runs as root") });
    expect(root.started).toEqual([]);

    // Not knowing is not a yes.
    for (const unread of [undefined, async () => null, () => Promise.reject(new Error("x"))]) {
        const unknown = context(unread);
        expect((await runtime.deployApplication(asked, unknown.ctx)).ok).toBe(false);
        expect(unknown.started).toEqual([]);
    }
});

it("lets another user's image past, and one that already served", async () => {
    const asked = plan({ refuseRoot: true });
    const allowed = context(async () => "node");
    await new SwarmRuntime().deployApplication(asked, allowed.ctx);
    expect(allowed.started).toEqual(["stack"]);

    const imageUser = vi.fn(async () => "");
    const back = context(imageUser);
    const kept = { ...asked.build, rollbackImage: "polaris-release/web:1" };
    await new SwarmRuntime().deployApplication({ ...asked, build: kept }, back.ctx);
    expect(imageUser).not.toHaveBeenCalled();
    expect(back.started).toEqual(["stack"]);
});
