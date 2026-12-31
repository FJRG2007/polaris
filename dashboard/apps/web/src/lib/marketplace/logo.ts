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
    google: "google-ai",
    "google-deepmind": "google-ai",
    deepmind: "google-ai",
    meta: "llama",
    "meta-llama": "llama",
    facebook: "llama",
    mistralai: "mistral",
    "deepseek-ai": "deepseek",
    "x-ai": "xai",
    "z-ai": "zai",
    thudm: "zai",
    "zai-org": "zai",
    qwen: "qwen",
    "alibaba-nlp": "alibaba",
    minimaxai: "minimax",
    cohereforai: "cohere",
    coherelabs: "cohere",
    "perplexity-ai": "perplexity",
    xiaomimimo: "xiaomi",
    liquidai: "liquid",
    stepfun: "stepfun-ai",
    baidu: "qianfan",
    rekaai: "reka",
    fireworks: "fireworks-ai",
    "arcee-ai": "arcee",
    inceptionlabs: "inception",
    togethercomputer: "togetherai",
    "aion-labs": "aion",
    aionlabs: "aion",
    huggingfacetb: "huggingface",
    nvidia: "nvidia",
    "amazon-bedrock": "aws",
    ai2: "allenai",
    // Providers whose published name shares no word with their slug, or whose
    // first word is another company's.
    ai: "aiand",
    "50x": "fiftyx",
    vertex: "google-vertex",
    "vertex-anthropic": "google-vertex-anthropic",
    spacexsi: "xai",
    coreweave: "wandb",
    "charm-hyper": "hyper",
    "tencent-coding-plan": "tencent",
    "tencent-token-plan": "tencent",
    "sensenova-china": "sensenova",
    "ai-power-grid": "aipg",
    "pareto-by-unbiased": "unbiased",
    "inference-cooperative": "inference-coop",
    "huawei-cloud-maas": "huawei-maas",
    "oci-generative-ai": "oci",
    "salad-cloud-ai-gateway": "salad-cloud",
    "saladcloud-ai-gateway": "salad-cloud",
    "cloudcode-one": "cloudcode",
    "amd-token-factory-china": "amd",
    "amd-token-lab-global": "amd-tokenlab",
    "near-ai-cloud": "nearai",
    "kimi-for-coding-kimi-com": "moonshotai",
    "kimi-for-coding-kimi-ai": "moonshotai",
    superbot: "superbot-gg",
    privatemode: "privatemode-ai",
    cheapesttoken: "cheapest-token",
    qiniu: "qiniu-ai",
    qihang: "qihang-ai",
    clinepass: "cline-pass",
    wafer: "wafer.ai"
};

/** `name` as a slug: lowercase words joined by dashes. */
function slugOf(name: string): string {
    return name
        .toLowerCase()
        .replace(/^~/, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
}

/** A name's own slugs, longest first: "Vercel AI Gateway" is also "vercel-ai"
 *  and "vercel", and "DevPass (LLM Gateway)" is also what its brackets say. */
function shorterNames(name: string): string[] {
    const bracket = /\(([^)]+)\)/.exec(name)?.[1];
    const words = slugOf(name.replace(/\([^)]*\)/g, " ")).split("-");
    const found: string[] = [];
    for (let count = words.length; count > 0; count--) {
        const part = words.slice(0, count);
        found.push(MAKER_LOGO[part.join("-")] ?? part.join("-"), part.join("-"), part.join(""));
    }
    if (bracket) found.push(slugOf(bracket), slugOf(bracket).replace(/-/g, ""));
    return found.filter(Boolean);
}

/** The registry slugs of a catalog entry's maker, best first. */
export function marketLogoCandidates(entry: {
    id: string;
    source: string;
    maker: string;
}): string[] {
    const found: string[] = [];
    if (entry.source === "models.dev") {
        const slug = entry.id.slice(entry.id.indexOf(":") + 1).split("/")[0];
        if (slug) found.push(slug);
    }
    const maker = slugOf(entry.maker);
    if (maker) found.push(MAKER_LOGO[maker] ?? maker, maker, maker.replace(/-/g, ""));
    if (maker) found.push(...shorterNames(entry.maker));
    if (entry.source === "bedrock") found.push("aws");
    if (entry.source === "huggingface" && !maker) found.push("huggingface");
    return [...new Set(found)];
}
