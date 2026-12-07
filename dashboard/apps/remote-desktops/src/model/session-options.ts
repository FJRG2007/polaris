/**
 * What a person chooses before a session opens: where the sound plays, the
 * keyboard layout the remote computer is told, whether the system shortcuts go
 * to it, and whether it may reach their clipboard. Kept per person, for one
 * computer or as their default for all of them; the code below is the default
 * when neither is stored.
 *
 * Pure and client-safe: the dialog, the action and the RDP engine all read it.
 */

import { z } from "zod";

export const AUDIO_MODES = ["here", "off"] as const;
export type AudioMode = (typeof AUDIO_MODES)[number];

/**
 * Keyboard layouts as Windows LCIDs, the number RDP sends in its client core
 * data. 0 leaves it to the remote computer's own setting.
 */
export const KEYBOARD_LAYOUTS = [
    { id: 0, label: "server" },
    { id: 0x0409, label: "English (United States)" },
    { id: 0x0809, label: "English (United Kingdom)" },
    { id: 0x040a, label: "Español (España)" },
    { id: 0x080a, label: "Español (México)" },
    { id: 0x040c, label: "Français (France)" },
    { id: 0x0407, label: "Deutsch (Deutschland)" },
    { id: 0x0410, label: "Italiano (Italia)" },
    { id: 0x0816, label: "Português (Portugal)" },
    { id: 0x0416, label: "Português (Brasil)" },
    { id: 0x0413, label: "Nederlands (Nederland)" },
    { id: 0x041d, label: "Svenska (Sverige)" },
    { id: 0x0414, label: "Norsk (bokmål)" },
    { id: 0x0406, label: "Dansk (Danmark)" },
    { id: 0x040b, label: "Suomi (Suomi)" },
    { id: 0x0415, label: "Polski (Polska)" },
    { id: 0x0419, label: "Русский (Россия)" },
    { id: 0x0411, label: "日本語 (日本)" }
] as const;

const LAYOUT_IDS = new Set<number>(KEYBOARD_LAYOUTS.map((layout) => layout.id));

export const sessionOptionsSchema = z.object({
    audio: z.enum(AUDIO_MODES).default("here"),
    volume: z.number().int().min(0).max(100).default(80),
    keyboardLayout: z
        .number()
        .int()
        .refine((id) => LAYOUT_IDS.has(id))
        .default(0),
    keyboardCapture: z.boolean().default(true),
    clipboard: z.boolean().default(true)
});

export type SessionOptions = z.output<typeof sessionOptionsSchema>;

export const DEFAULT_SESSION_OPTIONS: SessionOptions = sessionOptionsSchema.parse({});

/**
 * Whatever was stored, as options: a field that is missing or no longer valid
 * (a layout taken off the list, an audio mode that went away) falls back to
 * its default instead of losing the rest.
 */
export function normalizeSessionOptions(raw: unknown): SessionOptions {
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(sessionOptionsSchema.shape) as (keyof SessionOptions)[]) {
        const field = sessionOptionsSchema.shape[key].safeParse(source[key]);
        out[key] = field.success ? field.data : DEFAULT_SESSION_OPTIONS[key];
    }
    return out as SessionOptions;
}

/** What the RDP engine is asked to do with the options. */
export interface RdpSettings {
    readonly clipboard: boolean;
    /** 0: do not send one, the remote computer keeps its own. */
    readonly keyboardLayout: number;
    /** Play the remote computer's sound here, at this gain (0..1); null: no sound channel. */
    readonly audioGain: number | null;
}

export function rdpSettings(options: SessionOptions): RdpSettings {
    return {
        clipboard: options.clipboard,
        keyboardLayout: options.keyboardLayout,
        audioGain: options.audio === "here" ? options.volume / 100 : null
    };
}

/** What VNC can carry of the same options: the clipboard, and nothing else. */
export function vncSettings(options: SessionOptions): { readonly clipboard: boolean } {
    return { clipboard: options.clipboard };
}

/**
 * Every redirection a person might expect from Remote Desktop Connection, and
 * whether a browser session here does it. `reason` is the message key that
 * says why not. `detected`: offered only when the RDP client loaded in the
 * page has it, and the session says so when it does not.
 */
export const REDIRECTIONS = [
    { id: "clipboard", supported: true, protocols: ["rdp", "vnc"] },
    { id: "audioHere", supported: true, detected: true, protocols: ["rdp"] },
    { id: "printers", supported: false, reason: "printers" },
    { id: "audioRemote", supported: false, reason: "audioRemote" },
    { id: "microphone", supported: false, reason: "microphone" },
    { id: "drives", supported: false, reason: "drives" },
    { id: "usb", supported: false, reason: "usb" },
    { id: "smartCards", supported: false, reason: "smartCards" }
] as const;
