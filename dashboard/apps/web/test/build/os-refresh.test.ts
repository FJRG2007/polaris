import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";

/**
 * Every image that upgrades its OS packages takes the weekly refresh.
 *
 * CI keeps layer caches, and a cached `apk upgrade`/`apt-get upgrade` stays
 * whatever it was the day the layer was first built. POLARIS_OS_REFRESH (the ISO
 * week, set by dashboard-publish.yml) is what makes that layer run again, so the
 * upgrade's stage has to declare it, the upgrade's own RUN has to read it (an
 * ARG only misses the cache where it is used), and the build step has to pass
 * it. An image that skips any of the three is republished with last month's
 * packages under a new date, which also hides it from the stale-image rebuild.
 */
describe("the weekly OS refresh", () => {
    const repo = join(__dirname, "..", "..", "..", "..", "..");
    const skip = new Set(["node_modules", ".next", "target", "dist", ".git", ".turbo"]);
    const upgrade = /\b(apk upgrade|apt-get (-y )?(dist-)?upgrade)\b/;

    const dockerfiles = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
            if (skip.has(entry.name)) return [];
            const path = join(dir, entry.name);
            if (entry.isDirectory()) return dockerfiles(path);
            return /^Dockerfile(\..+)?$/.test(entry.name) ? [path] : [];
        });

    /** Instructions with their line continuations joined. */
    const instructions = (text: string): string[] =>
        text
            .replace(/\\\r?\n/g, " ")
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line && !line.startsWith("#"));

    const upgrading = [join(repo, "crates"), join(repo, "dashboard")]
        .flatMap(dockerfiles)
        .filter((path) => upgrade.test(readFileSync(path, "utf8")))
        .map((path) => relative(repo, path).replace(/\\/g, "/"));

    const workflow = readFileSync(join(repo, ".github", "workflows", "dashboard-publish.yml"), "utf8");
    const steps = workflow.split(/uses: docker\/build-push-action@\S+/).slice(1).map((step) => {
        const body = step.split(/\n\s*- (name|uses|run|id|if):/)[0]!;
        const file = body.match(/^\s+file: (\S+)$/m)?.[1];
        const context = body.match(/^\s+context: (\S+)$/m)?.[1];
        return { dockerfile: file ?? (context ? `${context}/Dockerfile` : undefined), body };
    });

    it("finds the images that upgrade", () => {
        expect(upgrading.length).toBeGreaterThan(0);
    });

    for (const path of upgrading) {
        it(`${path} reads POLARIS_OS_REFRESH in every upgrade`, () => {
            let declared = false;
            for (const line of instructions(readFileSync(join(repo, path), "utf8"))) {
                if (/^FROM\s/i.test(line)) declared = false;
                if (/^ARG\s+POLARIS_OS_REFRESH\b/i.test(line)) declared = true;
                if (/^RUN\s/i.test(line) && upgrade.test(line)) {
                    expect(declared, line).toBe(true);
                    expect(line).toContain("${POLARIS_OS_REFRESH");
                }
            }
        });

        it(`${path} is built with POLARIS_OS_REFRESH passed`, () => {
            const builds = steps.filter((step) => step.dockerfile === path);
            expect(builds.length).toBeGreaterThan(0);
            for (const build of builds) {
                expect(build.body).toContain("POLARIS_OS_REFRESH=${{ needs.changes.outputs.os_refresh }}");
            }
        });
    }
});
