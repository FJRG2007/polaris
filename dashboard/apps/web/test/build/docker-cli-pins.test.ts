import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The Go programs Polaris ships, and the one script that builds them.
 *
 * The host daemon and the one-shot updater run the same Docker CLI, compose and
 * buildx: the updater rebuilds and redeploys what hostd deploys, so the two must
 * never drive the engine with different tools, and the updater needs buildx
 * because compose hands every build to it. The VPN and the network filter ship
 * Headscale and Blocky. All of them are compiled from pinned sources by
 * dashboard/docker/go-tools/build.sh with one Go toolchain, so a version is
 * moved in one place and every image that carries the tool moves with it.
 */
describe("the Go tools", () => {
    const repo = join(__dirname, "..", "..", "..", "..", "..");
    const read = (...path: string[]): string => readFileSync(join(repo, ...path), "utf8");

    const script = read("dashboard", "docker", "go-tools", "build.sh");
    const images = {
        hostd: { file: read("crates", "polaris-hostd", "Dockerfile"), tools: ["docker", "compose", "buildx"] },
        updater: { file: read("dashboard", "docker", "updater", "Dockerfile"), tools: ["docker", "compose", "buildx"] },
        vpn: { file: read("dashboard", "services", "vpn", "Dockerfile"), tools: ["headscale"] },
        filter: { file: read("dashboard", "services", "dns-blocker", "Dockerfile"), tools: ["blocky"] }
    };

    /** The TOOLS table: name -> [repository, tag, commit]. */
    const pins = new Map<string, string[]>();
    for (const match of script.matchAll(/^(\w+)\s+(https:\/\/github\.com\/\S+)\s+(v\S+)\s+(\S+)$/gm)) {
        pins.set(match[1]!, [match[2]!, match[3]!, match[4]!]);
    }

    it("pins every tool to a tag and the full commit it resolves to", () => {
        for (const tool of ["docker", "compose", "buildx", "headscale", "blocky"]) {
            const pin = pins.get(tool);
            expect(pin, tool).toBeDefined();
            expect(pin![2], `${tool} commit`).toMatch(/^[0-9a-f]{40}$/);
        }
    });

    it("raises libraries to exact versions only", () => {
        const bumps = script.slice(script.indexOf('BUMPS="'), script.indexOf('"', script.indexOf('BUMPS="') + 7));
        const lines = bumps.split("\n").slice(1).filter(Boolean);
        expect(lines.length).toBeGreaterThan(0);
        for (const line of lines) expect(line).toMatch(/^[a-z0-9./-]+@v\d+\.\d+\.\d+$/);
    });

    for (const [name, image] of Object.entries(images)) {
        it(`${name} builds its tools with the shared script`, () => {
            const run = image.file.match(/^RUN OUT=\/out sh \/go-tools\/build\.sh (.+)$/m);
            expect(run?.[1]?.split(" ")).toEqual(image.tools);
        });
    }

    it("builds every image's tools with the same Go", () => {
        const toolchains = Object.values(images).map((image) => image.file.match(/^FROM --platform=\$BUILDPLATFORM (golang:\S+) AS go-tools$/m)?.[1]);
        expect(toolchains[0]).toMatch(/^golang:\d+\.\d+\.\d+-alpine/);
        expect(new Set(toolchains).size).toBe(1);
    });

    it("installs the CLI and both plugins in the host daemon and the updater", () => {
        for (const image of [images.hostd, images.updater]) {
            expect(image.file).toContain("COPY --from=go-tools /out/docker /usr/local/bin/docker");
            expect(image.file).toContain(
                "COPY --from=go-tools /out/docker-compose /out/docker-buildx /usr/local/libexec/docker/cli-plugins/"
            );
        }
    });
});
