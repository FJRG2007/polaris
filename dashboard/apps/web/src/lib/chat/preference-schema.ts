/**
 * One person's Chat settings: the schema, the defaults and the forgiving read.
 *
 * Kept free of the database so the chat screens can read a cached copy with the
 * same rules the server applies. Reading fills every missing or unreadable
 * field with its default, so a setting added later is there for everybody with
 * no row to migrate; writing is strict (`chatPreferencesSchema`).
 */

import { z } from "zod";

/** Where a message's text goes when it came with pictures or videos: above
 *  them, as Discord draws it, or under them, as WhatsApp does. */
export const CAPTION_POSITIONS = ["above", "below"] as const;

export type CaptionPosition = (typeof CAPTION_POSITIONS)[number];

/** The most people one listener mutes or turns down on the soundboard. */
export const SOUNDBOARD_PEOPLE_MAX = 500;

/** An account id, or a guest's seat - never longer than a sound reference. */
const personId = z.string().min(1).max(160);

const level = z.number().finite().min(0).max(1);

/**
 * How other people's soundboard sounds play for this account, on every device -
 * Discord keeps its soundboard volume on the account the same way. Absent until
 * the account first changes one, so a device that already holds settings of its
 * own hands them up instead of being reset to the defaults.
 */
export const soundboardSyncSchema = z.object({
    enabled: z.boolean(),
    volume: level,
    muted: z.array(personId).max(SOUNDBOARD_PEOPLE_MAX),
    people: z
        .record(personId, level)
        .refine((value) => Object.keys(value).length <= SOUNDBOARD_PEOPLE_MAX)
});

export type SoundboardSync = z.infer<typeof soundboardSyncSchema>;

const fields = {
    captionPosition: z.enum(CAPTION_POSITIONS),
    soundboard: soundboardSyncSchema.optional()
};

export const chatPreferencesSchema = z.object(fields);

export type ChatPreferences = z.infer<typeof chatPreferencesSchema>;

export const DEFAULT_CHAT_PREFERENCES: ChatPreferences = { captionPosition: "above" };

/** Every field present and valid, whatever the stored document holds. Takes
 *  the stored JSON text or an already parsed value. */
export function readChatPreferences(raw: unknown): ChatPreferences {
    let parsed: unknown = raw;
    if (typeof raw === "string") {
        try {
            parsed = JSON.parse(raw);
        } catch {
            parsed = {};
        }
    }
    const value = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
    const captionPosition = fields.captionPosition.safeParse(value.captionPosition);
    // All or nothing: a half-readable copy is treated as never synced, so the
    // device that reads it hands its own up rather than adopting a guess.
    const soundboard = soundboardSyncSchema.safeParse(value.soundboard);
    return {
        captionPosition: captionPosition.success
            ? captionPosition.data
            : DEFAULT_CHAT_PREFERENCES.captionPosition,
        ...(soundboard.success ? { soundboard: soundboard.data } : {})
    };
}

/** Whether two readings hold the same settings. */
export function sameChatPreferences(a: ChatPreferences, b: ChatPreferences): boolean {
    return JSON.stringify(readChatPreferences(a)) === JSON.stringify(readChatPreferences(b));
}

/** Whether a message's text is drawn under its attachments for this reader:
 *  only when they chose "below" and there is both text and something visual. */
export function captionGoesBelow(
    position: CaptionPosition,
    message: { readonly body: string; readonly attachments: readonly { readonly contentType: string }[] }
): boolean {
    if (position !== "below" || !message.body.trim()) return false;
    return message.attachments.some(
        (file) => file.contentType.startsWith("image/") || file.contentType.startsWith("video/")
    );
}
