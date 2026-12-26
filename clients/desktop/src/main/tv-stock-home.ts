/**
 * The system mode's rung past set-home-activity: Google TV's own launcher takes Home back while it
 * stays enabled, so it is turned off (`pm disable-user`, nothing is uninstalled), as
 * `tv/launcher/build-and-install.sh` does. Only a launcher known by name, only once Polaris TV was
 * seen starting, and only while Home then resolves to it; otherwise it is turned back on. What was
 * turned off is written down on this computer before the TV is told, and an app-only install turns
 * it back on.
 */

import { dirname, join } from "node:path";
import type { TvControl } from "@/shared/bridge";
import type { AdbConnection } from "./adb-client";
import { mkdir, readFile, writeFile } from "node:fs/promises";

type Shell = Pick<AdbConnection, "shell">;

/** KNOWN_STOCK_LAUNCHERS of `tv/launcher/build-and-install.sh`. */
export const STOCK_LAUNCHERS: readonly string[] = [
    "com.google.android.tvlauncher",
    "com.google.android.apps.tv.launcherx",
    "com.google.android.leanbacklauncher",
    "com.mitv.tvhome"
];

/** Google TV's setup wizard: it can take Home, and crash-loop the set, once the stock launcher is off. */
export const SETUP_WIZARD = "com.google.android.tungsten.setupwraith";

const EVERY_TARGET: readonly string[] = [...STOCK_LAUNCHERS, SETUP_WIZARD];
const HOME_INTENT = "-a android.intent.action.MAIN -c android.intent.category.HOME";
export const HOME_RESOLVE = `cmd package resolve-activity --brief ${HOME_INTENT}`;
export const HOME_CLAIMS = `cmd package query-activities --brief ${HOME_INTENT}`;
export const DISABLED_READ = "pm list packages -d";
export const WIFI_OWNERS_READ = "dumpsys wifi | grep -o 'cname=[^ ]*'";

/** The `package/activity` words of a resolve or query answer. */
function components(output: string): string[] {
    return output.split(/\s+/).filter((word) => /^[\w.]+\/[\w.$]+$/.test(word));
}

function packageOf(component: string): string {
    return component.slice(0, component.indexOf("/"));
}

/** Which of `names` a `pm list packages` answer holds, by exact name. */
export function listed(listing: string, names: readonly string[]): string[] {
    const lines = new Set(listing.split(/\r?\n/).map((line) => line.trim()));
    return names.filter((name) => lines.has(`package:${name}`));
}

/**
 * The stock launcher to turn off: the one that owned Home, else the only known one still claiming it
 * (Home already ours from an earlier set-home-activity, or Android's chooser). Null when there is
 * none, or several with none of them the owner.
 */
export function stockToDisable(homeBefore: string, claims: string): string | null {
    const owner = components(homeBefore).map(packageOf).find((name) => STOCK_LAUNCHERS.includes(name));
    if (owner) return owner;
    const claiming = [...new Set(components(claims).map(packageOf))].filter((name) => STOCK_LAUNCHERS.includes(name));
    return claiming.length === 1 ? (claiming[0] ?? null) : null;
}

/**
 * Whether the setup wizard may be turned off. Android deletes the Wi-Fi networks an app saved when
 * that app is disabled, so it stays when it owns one, and when the owners could not be read.
 */
export function wizardMayBeDisabled(wifiOwners: string): boolean {
    const owners = wifiOwners.match(/cname=\S*/g) ?? [];
    return owners.length > 0 && !owners.some((owner) => owner.includes("setupwraith"));
}

/** Only names this module may turn off are read back: the record goes into shell commands. */
export function readRecord(text: string): string[] {
    const lines = new Set(text.split(/\r?\n/).map((line) => line.trim()));
    return EVERY_TARGET.filter((name) => lines.has(name));
}

/** The record of one TV, by its serial so a new address or a cable still finds it. */
export function recordPath(backups: string, tv: string): string {
    return join(backups, `disabled-${tv.trim().replace(/[^A-Za-z0-9-]/g, "-").slice(0, 64)}.txt`);
}

async function recorded(record: string): Promise<string[]> {
    return readRecord(await readFile(record, "utf8").catch(() => ""));
}

async function keepRecord(record: string, names: readonly string[]): Promise<void> {
    await mkdir(dirname(record), { recursive: true });
    await writeFile(record, names.map((name) => `${name}\n`).join(""));
}

/** Turns packages back on and answers the ones the TV still lists as disabled. */
async function enable(adb: Shell, names: readonly string[]): Promise<string[]> {
    for (const name of names) await adb.shell(`pm enable --user 0 ${name}`);
    return listed(await adb.shell(DISABLED_READ), names);
}

/** The launchers first, so the setup wizard is never the only Home on the way back. */
function launchersFirst(names: readonly string[]): string[] {
    return [...names].sort((left, right) => Number(left === SETUP_WIZARD) - Number(right === SETUP_WIZARD));
}

export interface StockHomeResult {
    /** Whether Home resolves to Polaris TV now. */
    readonly ours: boolean;
    readonly control: readonly TvControl[];
}

/**
 * Turns the stock launcher off, with the setup wizard first where that is safe, and keeps it off only
 * if Home then resolves to Polaris TV. Never throws: every way it can end is a line in `control`.
 */
export async function disableStockHome(
    adb: Shell,
    options: {
        readonly record: string;
        readonly homeBefore: string;
        readonly homeActivity: string;
        readonly isOurs: (resolved: string) => boolean;
    }
): Promise<StockHomeResult> {
    const { record, homeBefore, homeActivity, isOurs } = options;
    const setHome = `cmd package set-home-activity --user 0 ${homeActivity}`;
    const off: string[] = [];
    let wizard: TvControl | null = null;
    let ours = false;
    const ended = (state: "got" | "refused" | "skipped"): StockHomeResult => ({
        ours,
        control: [{ rung: "stock-home", state }, ...(wizard ? [wizard] : [])]
    });
    try {
        ours = isOurs(await adb.shell(HOME_RESOLVE));
        const offBefore = listed(await adb.shell(DISABLED_READ), EVERY_TARGET);
        const stock = stockToDisable(homeBefore, await adb.shell(HOME_CLAIMS));
        if (!stock && !offBefore.some((name) => name !== SETUP_WIZARD)) return ended("skipped");
        // A Polaris TV that does not start must never be all the TV has left.
        const started = await adb.shell(`am start -W -n ${homeActivity}`);
        if (!/Status: ok/.test(started) || /^Error/m.test(started)) return ended("refused");

        const targets: string[] = [];
        const present = listed(await adb.shell(`pm list packages ${SETUP_WIZARD}`), [SETUP_WIZARD]).length > 0;
        if (present && !offBefore.includes(SETUP_WIZARD)) {
            // grep answers nothing for a TV with no saved network, which also keeps the wizard.
            if (wizardMayBeDisabled(await adb.shell(WIFI_OWNERS_READ).catch(() => ""))) targets.push(SETUP_WIZARD);
            else wizard = { rung: "setup-wizard", state: "kept" };
        }
        // The wizard goes first: a set restarting on its recovery screen can reset itself (tv/docs/TROUBLESHOOTING.md).
        if (stock) targets.push(stock);
        if (targets.length > 0) {
            await keepRecord(record, [...new Set([...(await recorded(record)), ...targets])]);
            off.push(...targets);
        }
        // One line, so Home is set again even if the connection drops after the disable: Android
        // forgets the preference whenever the set of Home apps changes.
        await adb.shell([...targets.map((name) => `pm disable-user --user 0 ${name}`), setHome].join("; "));

        const disabled = listed(await adb.shell(DISABLED_READ), EVERY_TARGET);
        ours = isOurs(await adb.shell(HOME_RESOLVE));
        if (!ours || (stock && !disabled.includes(stock))) throw new Error("Home did not move to Polaris TV");
        if (targets.includes(SETUP_WIZARD)) wizard = { rung: "setup-wizard", state: disabled.includes(SETUP_WIZARD) ? "got" : "refused" };
        return ended("got");
    } catch (caught) {
        console.error("[tv] stock home", caught);
        if (off.length > 0) {
            try {
                const still = await enable(adb, launchersFirst(off));
                await keepRecord(record, (await recorded(record)).filter((name) => !off.includes(name) || still.includes(name)));
                await adb.shell(setHome);
                ours = isOurs(await adb.shell(HOME_RESOLVE));
            } catch (undo) {
                // The record still names them, so an app-only install turns them back on.
                console.error("[tv] stock home undo", undo);
                ours = false;
            }
        }
        return ended("refused");
    }
}

/**
 * Turns back on what an earlier install turned off and hands Home to the stock launcher again.
 * Empty when there is nothing recorded for this TV. Never throws.
 */
export async function restoreStockHome(adb: Shell, record: string): Promise<TvControl[]> {
    const names = await recorded(record);
    if (names.length === 0) return [];
    try {
        const still = await enable(adb, launchersFirst(names));
        await keepRecord(record, still);
        const home = components(await adb.shell(HOME_CLAIMS)).find(
            (component) => names.includes(packageOf(component)) && packageOf(component) !== SETUP_WIZARD
        );
        if (home) await adb.shell(`cmd package set-home-activity --user 0 '${home}'`);
        return [{ rung: "stock-home", state: still.length === 0 ? "restored" : "refused" }];
    } catch (caught) {
        console.error("[tv] restore stock home", caught);
        return [{ rung: "stock-home", state: "refused" }];
    }
}
