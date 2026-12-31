/** Restarting a frozen server: the scripts the two sides share, and what a machine says
 *  back. What they do is tried on a real machine by the virtual machines workflow. */

import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { parseWatchdog } from "@/lib/overload-guard/report";
import { WATCHDOG_SCRIPTS } from "@/lib/overload-guard/watchdog-scripts";

it("runs the same scripts as the host daemon", () => {
    const rust = readFileSync(
        new URL("../../../../../crates/polaris-hostd/src/host_security.rs", import.meta.url),
        "utf8"
    );
    for (const script of Object.values(WATCHDOG_SCRIPTS)) {
        expect(rust).toContain(`r#"${script}"#`);
        expect(spawnSync("sh", ["-n", "-c", script]).status).toBe(0);
    }
});

it("leaves alone a machine it cannot be set up on", () => {
    const script = WATCHDOG_SCRIPTS["watchdog-on"].replaceAll("/run/systemd", "/nowhere");
    const { stdout } = spawnSync("sh", ["-c", script], { encoding: "utf8" });
    expect(parseWatchdog(stdout)).toBe("unsupported");
});

it("reads what a machine answers, and nothing else", () => {
    expect(parseWatchdog("noise\nPOLARIS_WATCHDOG=own\n")).toBe("own");
    expect(parseWatchdog("POLARIS_WATCHDOG=perhaps")).toBeNull();
    expect(parseWatchdog("")).toBeNull();
});
