import { describe, expect, it } from "vitest";
import { openAiSamplingFields, type OpenAiCompatibleServer } from "../../src/local-models/params";

const SAMPLING = { temperature: 0.7, topP: 0.9, topK: 40, minP: 0.05, repeatPenalty: 1.1, seed: 7 };
const OPENAI = { temperature: 0.7, top_p: 0.9, seed: 7 };

describe("OpenAI-compatible sampling fields", () => {
    it("sends vLLM its own sampler names", () => {
        expect(openAiSamplingFields("vllm", SAMPLING)).toEqual({ ...OPENAI, top_k: 40, min_p: 0.05, repetition_penalty: 1.1 });
    });

    it("leaves min_p out for LM Studio and keeps llama.cpp's spelling", () => {
        expect(openAiSamplingFields("lmstudio", SAMPLING)).toEqual({ ...OPENAI, top_k: 40, repeat_penalty: 1.1 });
        expect(openAiSamplingFields("llamacpp", SAMPLING)).toEqual({ ...OPENAI, top_k: 40, min_p: 0.05, repeat_penalty: 1.1 });
    });

    it.each(["jan", "gpt4all", "koboldcpp", "localai", "textgen", "tabbyapi", "aphrodite", "sglang"] as OpenAiCompatibleServer[])(
        "sends %s only OpenAI's own fields",
        (server) => {
            expect(openAiSamplingFields(server, SAMPLING)).toEqual(OPENAI);
        }
    );
});
