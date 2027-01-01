import * as ui from "@polaris/ui";
import type { TabColor } from "@/lib/polar/workbench/layout";

/** Where each color a tab can be given is among the ones Polaris suggests everywhere. */
const TAB_COLOR: Record<TabColor, number> = {
    blue: 0,
    teal: 1,
    green: 2,
    yellow: 3,
    orange: 4,
    red: 5,
    pink: 6,
    purple: 7,
    gray: 8
};
export const tabColor = (color: TabColor) => ({
    backgroundColor: ui.SUGGESTED_COLORS[TAB_COLOR[color]]
});
