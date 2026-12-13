/**
 * Which logo a catalog model is drawn with. The catalog names a maker three
 * ways: the models.dev provider slug inside the entry id, an OpenRouter
 * display name ("Z.ai", "Meta"), and a Hugging Face organization
 * ("meta-llama", "deepseek-ai"). The logo registry is keyed by integration
 * slug, so each spelling is mapped onto it here, once, and the card draws the
 * first candidate the registry has a file for - the monogram is what is left
 * when none does.
 *
 * Pure and client-safe.
 */

/** A maker's spelling, as a routers or the hub write it, onto a registry slug. */
export const MAKER_LOGO: Readonly<Record<string, string>> = {
    "google": "google-ai",
    "google-deepmind": "google-ai",
    "deepmind": "google-ai",
    "meta": "llama",
    "meta-llama": "llama",
    "facebook": "llama",
    "mistralai": "mistral",
    "deepseek-ai": "deepseek",
    "x-ai": "xai",
    "z-ai": "zai",
    "thudm": "zai",
    "zai-org": "zai",
    "qwen": "qwen",
    "alibaba-nlp": "alibaba",
    "minimaxai": "minimax",
    "cohereforai": "cohere",
    "coherelabs": "cohere",
    "perplexity-ai": "perplexity",
    "xiaomimimo": "xiaomi",
    "liquidai": "liquid",
    "stepfun": "stepfun-ai",
    "baidu": "qianfan",
    "rekaai": "reka",
    "fireworks": "fireworks-ai",
    "arcee-ai": "arcee",
    "inceptionlabs": "inception",
    "togethercomputer": "togetherai",
    "aion-labs": "aion",
    "aionlabs": "aion",
    "huggingfacetb": "huggingface",
    "nvidia": "nvidia",
    "amazon-bedrock": "aws",
    "ai2": "allenai"
};

/** The registry slugs of a catalog entry's maker, best first. */
export function marketLogoCandidates(entry: { id: string; source: string; maker: string }): string[] {
    const found: string[] = [];
    if (entry.source === "models.dev") {
        const slug = entry.id.slice(entry.id.indexOf(":") + 1).split("/")[0];
        if (slug) found.push(slug);
    }
    const maker = entry.maker
        .toLowerCase()
        .replace(/^~/, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
    if (maker) found.push(MAKER_LOGO[maker] ?? maker, maker, maker.replace(/-/g, ""));
    if (entry.source === "bedrock") found.push("aws");
    if (entry.source === "huggingface" && !maker) found.push("huggingface");
    return [...new Set(found)];
}
