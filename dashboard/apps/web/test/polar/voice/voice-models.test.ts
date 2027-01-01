import { describe, expect, it } from "vitest";
import { withCallFrame } from "@/lib/polar/call-frame";
import { geminiLiveSetup } from "@/lib/polar/gemini-live";
import { liveInstructions } from "@/lib/polar/voice-realtime";
import {
    DEFAULT_VOICE_SETTINGS,
    patchVoiceSettings,
    pickVoiceModel,
    voiceFor,
    voiceModel,
    voiceSettingsSchema
} from "@/lib/polar/voice-models";

describe("voice models and settings", () => {
    it("keeps the pick while its key is there, else the chat's provider, else the first", () => {
        expect(pickVoiceModel(["openai", "google-ai"], "gemini-4-live")?.id).toBe("gemini-4-live");
        expect(pickVoiceModel(["openai"], "gemini-4-live")?.id).toBe("gpt-realtime-2.1");
        expect(pickVoiceModel(["openai", "google-ai"], null, "google-ai")?.id).toBe(
            "gemini-live-1"
        );
        expect(pickVoiceModel([], "gemini-4-live")).toBeNull();
    });

    it("keeps a voice per model and drops one the model does not have", () => {
        const settings = patchVoiceSettings(DEFAULT_VOICE_SETTINGS, {
            voice: { model: "gemini-live-1", voice: "Puck" }
        });
        expect(voiceFor(voiceModel("gemini-live-1")!, settings)).toBe("Puck");
        expect(voiceFor(voiceModel("gpt-realtime-2.1")!, settings)).toBe("marin");
        expect(
            voiceFor(voiceModel("gemini-live-1")!, { voices: { "gemini-live-1": "gone" } })
        ).toBe("Kore");
    });

    it("reads an unreadable stored value as the default", () => {
        expect(voiceSettingsSchema.parse({ speed: "fast", language: "xx", handsFree: 3 })).toEqual(
            DEFAULT_VOICE_SETTINGS
        );
    });

    it("carries what was said into a reopened call, on every provider", () => {
        const history = [{ role: "user" as const, text: "the blue one" }];
        expect(liveInstructions("en-US", history)).toContain("Person: the blue one");
        expect(JSON.stringify(geminiLiveSetup("es-ES", { voice: "Puck", history }))).toContain(
            "the blue one"
        );
        expect(geminiLiveSetup("es-ES", { model: "gemini-4-live" }).model).toBe(
            "models/gemini-4-live"
        );
    });

    it("shows the model the call's frame on the newest message only, without touching the input", () => {
        const messages = [
            { role: "user" as const, content: "first" },
            { role: "assistant" as const, content: "ok" },
            { role: "user" as const, content: "what am I looking at" }
        ];
        const sent = withCallFrame(messages, "data:image/jpeg;base64,QUJD");
        expect(sent[2]!.content).toEqual([
            { type: "text", text: "what am I looking at" },
            { type: "image", image: "QUJD", mediaType: "image/jpeg" }
        ]);
        expect(sent[0]).toBe(messages[0]);
        expect(messages[2]!.content).toBe("what am I looking at");
        expect(withCallFrame(messages, null)).toEqual(messages);
    });
});
