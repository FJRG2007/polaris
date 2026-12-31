/**
 * A server that freezes restarts by itself.
 *
 * A frozen machine answers nothing, so nothing outside it can help and somebody has to
 * go and press its button. Linux has a timer for this: the first process tells it
 * every so often that it is still running, and three minutes without a word restart
 * the machine. The one in the hardware is used where there is one, and the kernel's
 * own where there is not, loaded by name on every boot because Ubuntu keeps it out of
 * the modules it loads from a list. A machine where something else already does this
 * is left alone.
 *
 * Server-only.
 */

import { upkeep } from "./upkeep";
import { parseWatchdog } from "./report";
import { WATCHDOG_SCRIPTS } from "./watchdog-scripts";

export const watchdog = upkeep({
    key: "servers.watchdog",
    what: "watchdog",
    on: "watchdog-on",
    off: "watchdog-off",
    scripts: WATCHDOG_SCRIPTS,
    parse: parseWatchdog
});
