/**
 * Whether a listed model is something a person can chat with at all.
 *
 * A provider's `GET /models` lists everything a key can call: speech, image,
 * embedding and safety models beside the chat ones. Groq's list is where
 * `canopylabs/orpheus-v1-english` (a voice) and `whisper-large-v3` (a
 * transcriber) came from, offered in Polar's picker as models to chat with.
 * Two signals, read the way the list gives them: the entry's own `type` when
 * the provider states one (Venice, Together), else the model's family name.
 */

/** Families that only speak, transcribe, embed, rank, read images or
 *  classify: never a chat model, whatever else the list says of it. */
export const NOT_CHAT_FAMILIES = [
    "guard",
    "embed(?:ding)?s?",
    "rerank(?:er)?",
    "ocr",
    "whisper",
    "tts",
    "stt",
    "asr",
    "transcribe",
    "moderation",
    "orpheus",
    "playai",
    "speech",
    "upscaler?"
] as const;

/** One family word between separators, digits allowed after it. */
export const familyPattern = (families: readonly string[]) =>
    new RegExp(`(?:^|[-_/ .:])(?:${families.join("|")})(?=$|[-_/ .:\d])`, "i");

const NOT_CHAT = familyPattern(NOT_CHAT_FAMILIES);

/** `type` values providers give an entry that is not a chat model. */
const NOT_CHAT_TYPES = new Set([
    "image",
    "video",
    "audio",
    "tts",
    "asr",
    "stt",
    "speech",
    "transcribe",
    "transcription",
    "embedding",
    "embeddings",
    "rerank",
    "moderation",
    "upscale",
    "inpaint",
    "image_edit",
    "image_enhance",
    "image_to_svg",
    "video_upscale",
    "ocr",
    "3d",
    "music",
    "diarization",
    "bg_removal",
    "audio_separate"
]);

/** Whether a listed model can hold a chat: neither its stated type nor its
 *  family says otherwise. Pure. */
export function listedAsChat(model: { id: string; name?: string; type?: string }): boolean {
    if (model.type && NOT_CHAT_TYPES.has(model.type.trim().toLowerCase())) return false;
    const id = model.id.toLowerCase().split("/").pop() ?? "";
    return !NOT_CHAT.test(id) && !(model.name && NOT_CHAT.test(model.name));
}
