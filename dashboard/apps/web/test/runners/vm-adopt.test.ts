import { describe, expect, it } from "vitest";
import { incusPackaged } from "../../../../packages/core/src/runner-vm";
import { adoptWorkflow, planWorkflow } from "../../src/lib/runners/adopt-workflow";
import { installCommand } from "../../../virtual-machines/src/lib/install-plan";

const WORKFLOW = `on: push
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: npm test
  image:
    runs-on: ubuntu-latest
    steps:
      - uses: docker/build-push-action@v7
`;

describe("adopting with a virtual-machine pool", () => {
    it("moves image builds to the machines and only there", () => {
        expect(planWorkflow(WORKFLOW).eligible).toEqual(["test"]);
        expect(planWorkflow(WORKFLOW, true).eligible).toEqual(["test", "image"]);
        const out = adoptWorkflow(WORKFLOW, ["test", "image"], true);
        expect(out).toContain("outputs.label || 'ubuntu-latest'");
        expect(out).toContain("outputs.vm_label || 'ubuntu-latest'");
        expect(out).toContain("vm_label: ${{ steps.pick.outputs.vm_label }}");
    });

    it("teaches an older pick job to pass the machine label on", () => {
        const older = adoptWorkflow(WORKFLOW, ["test"]).replace(/ *vm_label: .*\n/, "");
        expect(adoptWorkflow(older, ["image"], true)).toContain("vm_label: ${{ steps.pick.outputs.vm_label }}");
    });
});

describe("where Incus comes packaged", () => {
    it("answers as the Virtual machines app does", () => {
        const cases = [["ubuntu", "debian", "24.04"], ["ubuntu", "debian", "22.04"], ["debian", "", "13"], ["debian", "", "12"], ["fedora", "", "42"], ["arch", "", ""], ["alpine", "", "3.20"], ["linuxmint", "ubuntu debian", "22"]] as const;
        for (const [id, like, version] of cases) {
            const file = `ID=${id}\nID_LIKE="${like}"\nVERSION_ID="${version}"\n`;
            expect(incusPackaged(id, like, version), `${id} ${version}`).toBe(installCommand(file) !== null);
        }
    });
});
