import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The database runs Polaris's own build of the official Postgres image, at the
 * tag dashboard/postgres/TAG names and dashboard-publish.yml pushes. An update
 * recreates the database only when the compose line changes, so the line and
 * TAG have to move together, and the build stays on the release the tag says.
 */
describe("the database image", () => {
    const dashboard = join(__dirname, "..", "..", "..", "..");
    const tag = readFileSync(join(dashboard, "postgres", "TAG"), "utf8").trim();
    const compose = readFileSync(join(dashboard, "docker", "docker-compose.yml"), "utf8");
    const dockerfile = readFileSync(join(dashboard, "postgres", "Dockerfile"), "utf8");

    it("is the published build at TAG", () => {
        const service = compose.split(/^ {2}postgres:\s*$/m)[1]?.split(/^ {2}\S/m)[0] ?? "";
        expect(service.match(/^\s+image: (\S+)$/m)?.[1]).toBe(
            `ghcr.io/fjrg2007/polaris-postgres:${tag}`
        );
    });

    it("is built from the official release its tag names", () => {
        const base = dockerfile.match(/^FROM postgres:(\S+)$/m)?.[1];
        expect(base).toBeDefined();
        expect(tag.startsWith(`${base}-`)).toBe(true);
        expect(base!.startsWith("16.")).toBe(true);
    });
});
