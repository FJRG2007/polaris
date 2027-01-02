/**
 * The change Polaris offers to a repository's workflow: the lines it adds, the
 * jobs it leaves alone, and that this repository adopted it the same way anybody
 * else does.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PICK_FILES } from "@/lib/runners/pick-files";
import { adoptWorkflow, PICK_RUNS_ON, planWorkflow, upgradePickJob } from "@/lib/runners/adopt-workflow";

const repo = (path: string) =>
    readFileSync(new URL(`../../../../../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

const WORKFLOW = `on: [push, pull_request]
jobs:
  # Unit tests.
  test:
    runs-on: ubuntu-latest
    steps:
      - run: npm test
  lint:
    needs: test
    runs-on: ubuntu-24.04
    steps:
      - run: npm run lint
  image:
    needs:
      - test
    runs-on: ubuntu-latest
    steps:
      - uses: docker/build-push-action@v6
  mac:
    runs-on: macos-latest
    steps:
      - run: make
`;

describe("adopting a workflow", () => {
    it("offers Linux jobs and says why the others stay on GitHub", () => {
        const plan = planWorkflow(WORKFLOW);
        expect(plan.eligible).toEqual(["test", "lint"]);
        expect(plan.skipped).toEqual([
            { job: "image", reason: "engine" },
            { job: "mac", reason: "notLinux" }
        ]);
    });

    it("adds the pick job and moves only the chosen jobs, keeping comments", () => {
        const out = adoptWorkflow(WORKFLOW, ["test", "lint", "image"]);
        expect(out).toContain(`  polaris-pick:\n    runs-on: ${PICK_RUNS_ON}\n`);
        expect(out).toContain("    needs: polaris-pick\n    runs-on: ${{ needs.polaris-pick.outputs.label || 'ubuntu-latest' }}");
        expect(out).toContain("    needs: [test, polaris-pick]\n    runs-on: ${{ needs.polaris-pick.outputs.label || 'ubuntu-24.04' }}");
        expect(out).toContain("  # Unit tests.\n  test:");
        expect(out).toContain("    needs:\n      - test\n    runs-on: ubuntu-latest");
        expect(planWorkflow(out).adopted).toBe(true);
        expect(adoptWorkflow(out, ["test"])).toBe(out);
    });

    it("never touches a workflow that runs a stranger's code with the repository's rights", () => {
        const text = WORKFLOW.replace("[push, pull_request]", "[pull_request_target]");
        expect(planWorkflow(text).refused).toBe("untrustedTrigger");
        expect(adoptWorkflow(text, ["test"])).toBe(text);
    });
});

describe("an older pick job", () => {
    const old = adoptWorkflow(WORKFLOW, ["test"]).replace(PICK_RUNS_ON, "ubuntu-latest");
    const decides = "  polaris-pick:\n    runs-on: ubuntu-latest";

    it("is moved to the runner the variable names, and nothing else changes", () => {
        const updated = upgradePickJob(old);
        expect(updated).toBe(old.replace(decides, `  polaris-pick:\n    runs-on: ${PICK_RUNS_ON}`));
        expect(upgradePickJob(updated)).toBe(updated);
    });

    it("is left alone when somebody chose its machine, and so is a workflow without one", () => {
        const chosen = old.replace(decides, "  polaris-pick:\n    runs-on: ubuntu-24.04");
        expect(upgradePickJob(chosen)).toBe(chosen);
        expect(upgradePickJob(WORKFLOW)).toBe(WORKFLOW);
    });
});

describe("this repository", () => {
    it("carries the files Polaris writes into any repository", () => {
        for (const file of PICK_FILES) expect(repo(file.path), file.path).toBe(file.content);
    });

    it("uses them on its web test shards", () => {
        const text = repo(".github/workflows/dashboard-ci.yml");
        expect(planWorkflow(text).adopted).toBe(true);
        expect(text).toContain("needs: [plan, polaris-pick]\n    if:");
    });
});
