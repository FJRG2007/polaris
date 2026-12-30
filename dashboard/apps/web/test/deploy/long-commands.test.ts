import { expect, it, vi } from "vitest";

const asked: unknown[] = [];

vi.mock("@polaris/hostd-client", () => ({
    HostdClient: class {
        async execRun(_container: string, _argv: string[], options: unknown) {
            asked.push(options);
            return { code: 0, output: "" };
        }
    }
}));

const { HostdPorts } = await import("@/lib/deploy/ports-hostd");
const { runStep } = await import("@/lib/database-ops/ops");

it("waits a day for a database that is silent while it is copied, and not for anything else", async () => {
    const ports = new HostdPorts();
    await runStep(ports, "box", { argv: ["pg_dump"], describe: "Copying" });
    await ports.runIn("box", ["true"]);
    expect(asked[0]).toMatchObject({ idleMs: 24 * 3_600_000 });
    expect(asked[1]).not.toHaveProperty("idleMs");
});
