/**
 * An AMD or Intel card reaches a container only as its device nodes: `/dev/dri`
 * (or a render node under it) for Vulkan, `/dev/kfd` beside it for ROCm, with
 * the host's group for them by number. Nothing else under `/dev` is accepted,
 * here for a server reached over SSH and in the host daemon for this machine -
 * and both write the same lines, which the last test holds against the daemon's
 * own source.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { deviceLines, forCompose, renderComposeYaml, validDevicePath, type ComposeSpec } from "../src/compose-spec.js";

function llama(over: Partial<ComposeSpec["services"][number]> = {}): ComposeSpec {
    return {
        project: "polaris-llama-0123abcd",
        services: [
            {
                name: "polaris-llama-0123abcd",
                image: "ghcr.io/ggml-org/llama.cpp:server-vulkan-b12352",
                env: {},
                ports: [],
                volumes: [],
                labels: {},
                networks: [],
                ...over
            }
        ],
        volumes: [],
        networks: []
    };
}

describe("a device node", () => {
    it("is only /dev/dri, one of its render nodes, or /dev/kfd", () => {
        for (const good of ["/dev/dri", "/dev/kfd", "/dev/dri/renderD128", "/dev/dri/renderD200", "/dev/dri/renderD255"]) {
            expect(validDevicePath(good), good).toBe(true);
        }
        for (const bad of [
            "",
            "/dev",
            "/dev/dri/",
            "/dev/dri/card0",
            "/dev/dri/by-path",
            "/dev/dri/renderD127",
            "/dev/dri/renderD256",
            "/dev/dri/renderD0128",
            "/dev/dri/../sda",
            "/dev/dri/renderD128/..",
            "/dev/kfd/../mem",
            "/dev/sda",
            "/dev/mem",
            "/dev/nvidiactl",
            "/var/run/docker.sock",
            "dev/dri",
            "/dev/dri:/dev/sda",
            "/dev/dri\n",
            " /dev/dri"
        ]) {
            expect(validDevicePath(bad), JSON.stringify(bad)).toBe(false);
        }
    });
});

describe("the devices of a service", () => {
    it("are rendered with the same path inside, and the groups by number", () => {
        const yaml = renderComposeYaml(forCompose(llama({ devices: ["/dev/kfd", "/dev/dri"], groupAdd: [44, 992] })), "/vol", "/mnt");
        expect(yaml).toContain(
            ["    devices:", '      - "/dev/kfd:/dev/kfd"', '      - "/dev/dri:/dev/dri"', "    group_add:", '      - "44"', '      - "992"'].join("\n")
        );
        // Not a reservation: nothing under deploy: is written for them.
        expect(yaml).not.toContain("deploy:");
    });

    it("are absent when the service asks for none", () => {
        const yaml = renderComposeYaml(llama(), "/vol", "/mnt");
        expect(yaml).not.toContain("devices:");
        expect(yaml).not.toContain("group_add:");
        expect(deviceLines({ name: "x" })).toEqual([]);
    });

    it("refuse what the host daemon refuses, naming the service", () => {
        const refused: Partial<ComposeSpec["services"][number]>[] = [
            { devices: ["/dev/sda"] },
            { devices: ["/dev/dri/../mem"] },
            { devices: ["/dev/dri", "/dev/dri"] },
            { groupAdd: [44] },
            { devices: ["/dev/dri"], groupAdd: [0] },
            { devices: ["/dev/dri"], groupAdd: [70_000] },
            { devices: ["/dev/dri"], groupAdd: [1.5] },
            { devices: ["/dev/dri"], groupAdd: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
            { devices: Array.from({ length: 17 }, (_, index) => `/dev/dri/renderD${128 + index}`) }
        ];
        for (const over of refused) {
            expect(() => renderComposeYaml(llama(over), "/vol", "/mnt"), JSON.stringify(over)).toThrow(/polaris-llama-0123abcd/);
        }
    });

    it("are written exactly as the host daemon writes them", () => {
        const rust = readFileSync(fileURLToPath(new URL("../../../../crates/polaris-hostd/src/deploy.rs", import.meta.url)), "utf8");
        // The allow-list, the ceilings and the two blocks, in the daemon's words.
        expect(rust).toContain('if path == "/dev/dri" || path == "/dev/kfd"');
        expect(rust).toContain('path.strip_prefix("/dev/dri/renderD")');
        expect(rust).toContain("Ok(128..=255)");
        expect(rust).toContain("const MAX_DEVICES: usize = 16;");
        expect(rust).toContain("const MAX_GROUPS: usize = 8;");
        expect(rust).toContain('out.push_str("    devices:\\n");');
        expect(rust).toContain('yaml_quote(&format!("{device}:{device}"))');
        expect(rust).toContain('out.push_str("    group_add:\\n");');
        expect(rust).toContain('out.push_str(&format!("      - \\"{group}\\"\\n"));');
        // The same spec field names on both sides: camelCase `devices` and `groupAdd`.
        expect(rust).toContain("pub devices: Vec<String>,");
        expect(rust).toContain("pub group_add: Vec<u32>,");
        expect(rust).toMatch(/#\[serde\(deny_unknown_fields, rename_all = "camelCase"\)\]\npub struct ServiceSpec \{/);
    });
});
