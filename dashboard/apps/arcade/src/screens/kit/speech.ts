/** Saying something aloud with the browser's own voice, at the game's volume and
 *  never while muted or with the page hidden. */

import { readAudio } from "./audio-settings";

export const canSpeak = (): boolean =>
    typeof window !== "undefined" && "speechSynthesis" in window;

export function say(text: string, lang: string | undefined): void {
    const { muted, volume } = readAudio();
    if (!canSpeak() || muted || document.hidden) return;
    const line = new SpeechSynthesisUtterance(text);
    if (lang) line.lang = lang;
    line.volume = volume;
    // A new ball replaces one still being said, so the voice never falls behind
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(line);
}
