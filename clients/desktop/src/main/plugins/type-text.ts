/**
 * A custom action's `text` step: the text is typed into the program in front
 * the way the launcher's "Paste to active app" does it (`launcher-paste.ts`) -
 * put on the clipboard and pasted with the system's keys - so every character
 * and line break arrives as written, in any keyboard layout. Text the
 * clipboard held before is put back once the program has read it.
 */

import { clipboard } from "electron";
import { pressPaste } from "../launcher-paste";

/** How long the program in front gets to read the clipboard before it is given back. */
export const RESTORE_AFTER_MS = 400;

export async function typeText(text: string): Promise<boolean> {
    const before = clipboard.readText();
    clipboard.writeText(text);
    const pasted = await pressPaste().catch(() => false);
    setTimeout(() => {
        // Only when nothing else replaced it meanwhile.
        if (clipboard.readText() === text) clipboard.writeText(before);
    }, RESTORE_AFTER_MS);
    return pasted;
}
