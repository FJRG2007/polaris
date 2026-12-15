/**
 * A custom action's `text` step: the text is typed into the program in front
 * the way the launcher's "Paste to active app" does it (`launcher-paste.ts`) -
 * put on the clipboard and pasted with the system's keys - so every character
 * and line break arrives as written, in any keyboard layout. Text the
 * clipboard held before is put back once the program has read it.
 */

import { clipboard } from "electron";
import { pressPaste } from "../launcher-paste";
import { sharedWindowsLister } from "../game-detect";

/** How long the program in front gets to read the clipboard before it is given back. */
export const RESTORE_AFTER_MS = 400;

export async function typeText(text: string): Promise<boolean> {
    const before = await clipboard.readText();
    // Asynchronous in Electron 44: the keys must not be pressed before the text is there.
    await clipboard.writeText(text);
    // The program in front is the one meant here (a device button, not the launcher): Ctrl+V straight away.
    const pasted = await (process.platform === "win32" ? sharedWindowsLister().sendKeys([0x11, 0x56]) : pressPaste()).catch(() => false);
    setTimeout(() => {
        // Only when nothing else replaced it meanwhile.
        void clipboard.readText().then((now) => { if (now === text) clipboard.writeText(before); }, () => undefined);
    }, RESTORE_AFTER_MS);
    return pasted;
}
