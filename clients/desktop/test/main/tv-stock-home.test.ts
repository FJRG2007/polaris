/**
 * Turning the TV's own launcher off: which one, when the setup wizard stays, that Home is read back,
 * that everything is undone when it did not move, and that an app-only install brings it back.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    disableStockHome,
    readRecord,
    recordPath,
    restoreStockHome,
    SETUP_WIZARD,
    stockToDisable,
    wizardMayBeDisabled
} from "../../src/main/tv-stock-home";

const LAUNCHERX = "com.google.android.apps.tv.launcherx";
const OURS = "app.polaris.tv/.MainActivity";
const STOCK_HOME = `priority=2\n${LAUNCHERX}/.home.HomeActivity\n`;
const isOurs = (resolved: string) => resolved.split(/\s+/).includes(OURS);

/** A Google TV: what resolves as Home follows what is disabled and what was last set. */
function fakeTv(options: { sticky?: string; starts?: boolean; wifi?: string; dropAfterDisable?: boolean; } = {}) {
    const disabled = new Set<string>();
    const ran: string[] = [];
    let preferred = OURS;
    let dropped = false;
    const run = (command: string): string => {
        const [verb = ""] = command.split(" --user");
        const name = command.split(" ").at(-1) ?? "";
        if (verb === "pm disable-user") disabled.add(name);
        else if (verb === "pm enable") disabled.delete(name);
        else if (command.startsWith("cmd package set-home-activity")) preferred = name.replace(/'/g, "");
        else if (command === "pm list packages -d") return [...disabled].map((one) => `package:${one}`).join("\n");
        else if (command.startsWith("pm list packages ")) return `package:${name}`;
        else if (command.startsWith("cmd package resolve-activity"))
            return options.sticky && !disabled.has(options.sticky) ? `${options.sticky}/.Home` : preferred;
        else if (command.startsWith("cmd package query-activities"))
            return [OURS, ...(disabled.has(LAUNCHERX) ? [] : [`${LAUNCHERX}/.home.HomeActivity`])].join("\n");
        else if (command.startsWith("am start")) return options.starts === false ? "Error: Activity not started" : "Status: ok";
        else if (command.startsWith("dumpsys wifi")) return options.wifi ?? "cname=android.uid.system:1000";
        return "";
    };
    return {
        disabled,
        ran,
        shell: async (line: string) => {
            ran.push(line);
            const out = line.startsWith("dumpsys") ? run(line) : line.split("; ").map(run).join("\n");
            if (options.dropAfterDisable && !dropped && line.startsWith("pm disable-user")) {
                dropped = true;
                throw new Error("connection lost");
            }
            return out;
        }
    };
}

let folder = "";
let record = "";

beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "tv-stock-"));
    record = recordPath(folder, "SERIAL1");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
    vi.restoreAllMocks();
    await rm(folder, { recursive: true, force: true });
});

const disable = (adb: ReturnType<typeof fakeTv>, homeBefore = STOCK_HOME) =>
    disableStockHome(adb, { record, homeBefore, homeActivity: OURS, isOurs });
const written = async () => readRecord(await readFile(record, "utf8").catch(() => ""));

describe("which launcher is turned off", () => {
    it("is the stock one that owned Home", () => {
        expect(stockToDisable(STOCK_HOME, "")).toBe(LAUNCHERX);
    });

    it("is the only stock one still claiming Home when Home is already ours or the chooser", () => {
        expect(stockToDisable(OURS, `${OURS}\n${LAUNCHERX}/.Home`)).toBe(LAUNCHERX);
        expect(stockToDisable("android/com.android.internal.app.ResolverActivity", `${LAUNCHERX}/.Home`)).toBe(LAUNCHERX);
    });

    it("is none for an unknown launcher, or two stock ones with neither the owner", () => {
        expect(stockToDisable("com.heytap.tv.launcher/.Home", "com.heytap.tv.launcher/.Home")).toBeNull();
        expect(stockToDisable(OURS, `${LAUNCHERX}/.Home\ncom.google.android.tvlauncher/.Home`)).toBeNull();
    });
});

describe("the setup wizard", () => {
    it("stays when a saved network is its own, or the owners could not be read", () => {
        expect(wizardMayBeDisabled("cname=android.uid.system:1000")).toBe(true);
        expect(wizardMayBeDisabled(`cname=android.uid.system\ncname=${SETUP_WIZARD}`)).toBe(false);
        expect(wizardMayBeDisabled("")).toBe(false);
        expect(wizardMayBeDisabled("Can't find service: wifi")).toBe(false);
    });
});

describe("turning it off", () => {
    it("turns off the wizard, then the launcher, and writes both down", async () => {
        const adb = fakeTv({ sticky: LAUNCHERX });
        expect(await disable(adb)).toEqual({
            ours: true,
            control: [{ rung: "stock-home", state: "got" }, { rung: "setup-wizard", state: "got" }]
        });
        expect([...adb.disabled]).toEqual([SETUP_WIZARD, LAUNCHERX]);
        expect(await written()).toEqual([LAUNCHERX, SETUP_WIZARD]);
    });

    it("keeps the wizard that owns the Wi-Fi, and says so", async () => {
        const adb = fakeTv({ wifi: `cname=${SETUP_WIZARD}` });
        expect((await disable(adb)).control).toEqual([{ rung: "stock-home", state: "got" }, { rung: "setup-wizard", state: "kept" }]);
        expect([...adb.disabled]).toEqual([LAUNCHERX]);
    });

    it("turns nothing off when Polaris TV does not start", async () => {
        const adb = fakeTv({ starts: false });
        expect((await disable(adb)).control).toEqual([{ rung: "stock-home", state: "refused" }]);
        expect(adb.disabled.size).toBe(0);
    });

    it("turns everything back on when Home does not move", async () => {
        const adb = fakeTv({ sticky: "com.other.home" });
        expect(await disable(adb)).toEqual({ ours: false, control: [{ rung: "stock-home", state: "refused" }] });
        expect(adb.disabled.size).toBe(0);
        expect(await written()).toEqual([]);
    });

    it("undoes what it did when the TV fails part way, without throwing", async () => {
        const adb = fakeTv({ dropAfterDisable: true });
        expect((await disable(adb)).control).toEqual([{ rung: "stock-home", state: "refused" }]);
        expect(adb.disabled.size).toBe(0);
    });

    it("is skipped when there is no stock launcher to turn off", async () => {
        const adb = fakeTv();
        adb.shell = async (command: string) => (command.startsWith("cmd package query") ? OURS : "");
        expect((await disable(adb, "com.other.home/.Home")).control).toEqual([{ rung: "stock-home", state: "skipped" }]);
    });
});

describe("an app-only install", () => {
    it("turns back on what was written down, launcher first, and gives it Home", async () => {
        const adb = fakeTv();
        await disable(adb);
        adb.ran.length = 0;
        expect(await restoreStockHome(adb, record)).toEqual([{ rung: "stock-home", state: "restored" }]);
        expect(adb.disabled.size).toBe(0);
        expect(adb.ran.filter((line) => line.startsWith("pm enable"))).toEqual([
            `pm enable --user 0 ${LAUNCHERX}`,
            `pm enable --user 0 ${SETUP_WIZARD}`
        ]);
        expect(adb.ran.at(-1)).toBe(`cmd package set-home-activity --user 0 '${LAUNCHERX}/.home.HomeActivity'`);
        expect(await written()).toEqual([]);
    });

    it("touches nothing where nothing was turned off, and reads only known names", async () => {
        const adb = fakeTv();
        expect(await restoreStockHome(adb, record)).toEqual([]);
        await writeFile(record, "com.evil; reboot\n");
        expect(await restoreStockHome(adb, record)).toEqual([]);
        expect(adb.ran).toEqual([]);
    });
});
