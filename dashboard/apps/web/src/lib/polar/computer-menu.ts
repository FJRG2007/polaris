/**
 * What "@" offers of the person's computers: each one, and the apps open on it.
 * A pick only aims the message; the computer still decides what may be used.
 *
 * Server-only.
 */

import type { MenuRow } from "@/lib/polar/menu/rows";
import { controllableComputers } from "@/lib/polar/computer-tools";
import { runComputerStep } from "@/lib/computers/computer-workspace";

/** Most apps one computer lists. */
const APPS_MOST = 30;

/** The names after "Open:" in a computer's app list. Pure. */
export function openApps(text: string): string[] {
    const line = /^Open: (.*)$/m.exec(text)?.[1]?.trim() ?? "";
    return line && line !== "none" ? line.split(", ").slice(0, APPS_MOST) : [];
}

export async function computerRows(userId: string): Promise<MenuRow[]> {
    const computers = await controllableComputers(userId);
    const several = computers.length > 1;
    const listed = await Promise.all(
        computers.map(async (computer) => {
            // A task of its own, given up at once: listing must not keep the computer.
            const task = `menu:${userId}`;
            const answer = await runComputerStep(computer.id, task, { kind: "list_apps" }).catch(() => null);
            await runComputerStep(computer.id, task, { kind: "end" }).catch(() => null);
            return { computer, apps: answer?.ok ? openApps(answer.text) : [] };
        })
    );
    const whole = listed.map(({ computer }): MenuRow => ({
        key: `computer:${computer.id}`,
        label: several ? computer.name : "Computer",
        detail: computer.name,
        icon: "computer",
        ref: { kind: "computer", id: computer.id, app: "" }
    }));
    const apps = listed.flatMap(({ computer, apps }) =>
        apps.map((app): MenuRow => ({
            key: `computer:${computer.id}:${app}`,
            label: app,
            detail: computer.name,
            icon: "computer",
            ref: { kind: "computer", id: computer.id, app }
        }))
    );
    return [...whole, ...apps];
}
