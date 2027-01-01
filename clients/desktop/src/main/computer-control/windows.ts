/** Windows: the looking helper (`eye-source`) and the typing one (`input-helper`). */

import { z } from "zod";
import { join } from "node:path";
import { eyeScript } from "./eye-source";
import { readdir } from "node:fs/promises";
import type { ComputerSystem } from "./system";
import type { Hands, StartApp } from "./engine";
import { spawnPowerShell } from "@/main/window-track";
import type { PixelRect } from "@/shared/remote-control";
import { helperClient, helperEye, rects } from "./client";
import { inputDriver, inputHelperScript, OWN_INPUT_MARK } from "@/main/input-helper";

export interface WindowsDeps {
    readonly onEscape: () => void;
    /** The typing helper died. */
    readonly onLost: () => void;
    /** Folders holding a `Microsoft/Windows/Start Menu`. */
    readonly menus: () => readonly string[];
    /** The program a Start menu shortcut starts; throws when it cannot be read. */
    readonly target: (shortcut: string) => string;
    readonly open: (shortcut: string) => Promise<void>;
}

export function windowsSystem(deps: WindowsDeps): ComputerSystem {
    const client = helperClient(() => spawnPowerShell(eyeScript()), (event) => {
        if (event === "esc") deps.onEscape();
    });
    const eye = helperEye(client, async (area, maxWidth, parts, masks) => {
        const raw = await client.request("capture", area.x, area.y, area.width, area.height, maxWidth, rects(parts), rects(masks));
        const shot = z.object({ data: z.string(), width: z.number().int(), height: z.number().int() }).safeParse(raw);
        return shot.success ? shot.data : null;
    });

    const hands = (): Hands => {
        const driver = inputDriver(spawnPowerShell(inputHelperScript(OWN_INPUT_MARK)), deps.onLost);
        const at = (x: number, y: number): PixelRect => ({ x, y, width: 1, height: 1 });
        let last = at(0, 0);
        return {
            move(x, y) {
                last = at(x, y);
                driver.apply([{ t: "move", x: 0, y: 0 }], last);
            },
            apply: (events) => driver.apply(events, last),
            type: (text) => driver.text(text),
            release: () => driver.release(last),
            close: () => driver.close(last)
        };
    };

    /** The Start menu's shortcuts, with the program each one starts. */
    const startApps = async (): Promise<StartApp[]> => {
        const found: StartApp[] = [];
        for (const root of deps.menus().map((folder) => join(folder, "Microsoft", "Windows", "Start Menu", "Programs"))) {
            const entries = await readdir(root, { recursive: true }).catch(() => [] as string[]);
            for (const entry of entries) {
                if (!entry.toLowerCase().endsWith(".lnk")) continue;
                const shortcut = join(root, entry);
                try {
                    const path = deps.target(shortcut);
                    if (!path.toLowerCase().endsWith(".exe")) continue;
                    found.push({ name: shortcut.slice(shortcut.lastIndexOf("\\") + 1, -4), path, shortcut });
                } catch {
                    // A shortcut Windows cannot read is not offered.
                }
            }
        }
        return found;
    };

    return { eye: () => eye, hands, startApps, launch: (found) => deps.open(found.shortcut), close: () => client.close() };
}
