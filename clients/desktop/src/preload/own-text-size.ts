/**
 * The account's text size in one of the app's own windows, from before its page
 * draws: it arrives as an argument of the window, never as a synchronous call,
 * which would hold the page until the main process is free. A window reloaded
 * after the size changed asks once more, and redraws only then.
 */

import { ipcRenderer } from "electron";
import { applyTextSize } from "./text-size";
import { readTextSize } from "@/shared/text-size";
import { CHANNELS, TEXT_SIZE_ARGUMENT } from "@/shared/bridge";

export function followTextSize(): void {
    const given = readTextSize(process.argv.find((arg) => arg.startsWith(TEXT_SIZE_ARGUMENT))?.slice(TEXT_SIZE_ARGUMENT.length));
    if (given !== null) applyTextSize(given);
    void ipcRenderer.invoke(CHANNELS.textSize).then((size: unknown) => {
        if (typeof size === "number" && size !== given) applyTextSize(size);
    });
    ipcRenderer.on(CHANNELS.textSizeChanged, (_event: unknown, size: unknown) => {
        if (typeof size === "number") applyTextSize(size);
    });
}
