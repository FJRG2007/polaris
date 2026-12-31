/**
 * The layout as this browser tab last had it. Walking from Polar to another
 * page and back can hand the page an answer from before the last changes, so
 * the one kept here wins. Browser only: a server has no "this tab".
 */

import type { WorkbenchLayout } from "@/lib/polar/workbench/layout";

let warm: WorkbenchLayout | null = null;

export function writeWarmLayout(layout: WorkbenchLayout): void {
    if (typeof window !== "undefined") warm = layout;
}

export function readWarmLayout(): WorkbenchLayout | null {
    return warm;
}
