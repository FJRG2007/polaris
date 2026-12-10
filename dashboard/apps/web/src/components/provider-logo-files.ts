/**
 * Logo files for the AI providers that have no drawn mark in `logos.tsx`: the
 * long tail the public model index (models.dev) adds to the catalog at runtime,
 * and the speech providers. Kept apart from the drawn marks so a provider
 * catalog change and a logo change never touch the same lines.
 *
 * Every file is its owner's trademark, shown only to name the provider. `mask`
 * is a single-ink mark filled with `currentColor`, so it follows every theme;
 * `image` is a mark on a tile of its own that reads on any surface as it is;
 * `chip` is a multi-ink mark too faint for some surface, drawn on a small dark
 * backdrop of our own so it reads the same in every theme.
 */

export interface ProviderLogoFile {
    readonly src: string;
    readonly ink: "mask" | "image" | "chip";
}

const INDEX_DIR = "/logos/providers/models-dev";

/**
 * Index providers drawn from the mark each one submitted to the models.dev
 * registry (MIT; `LICENSE-models-dev.txt` beside the files names the commit).
 * Single-ink files, so every one is a mask.
 */
const INDEX_MASKED: readonly string[] = [
    "abacus", "abliteratedllm", "above", "adaption", "adzuki", "agentrouter", "ai-router", "aiand",
    "aihubmix", "aimlapi", "ainetcafe", "aipg", "aistupidlevel", "aixy", "aki-io", "ambient",
    "amd", "anonrouter", "apiko", "augure", "auriko", "bailing", "bee", "blueclaw", "bothub",
    "boundless", "bumo", "byteplus", "cedarllm", "cheapaimodel", "cheapest-token", "cheapllm",
    "claudinio", "cloudcode", "cloudferro-sherlock", "concentrate", "confidential-ai",
    "coralbricks", "crossmodel", "daoxe", "dothoosh", "doubleword", "drun", "ebcloud", "echo",
    "empiriolabs", "engy", "entrim", "evroc", "ezkielyna", "fiftyx", "fortytwo", "freemodel",
    "frequency", "frogbot", "gisoo", "graphn", "greenpt", "hopper", "hostinger-router",
    "huawei-maas", "hubris", "humain", "hyper", "inceptron", "inco", "infer", "inferall",
    "inference", "inference-coop", "inferenceapis", "inferris", "infersia", "inferx", "isoquant",
    "iteracompute", "jalapeno", "jiekou", "joingonka", "jzstoken", "keln", "kitani", "klavo",
    "klokintegration", "korouter", "kosmik", "kunavo", "liquid", "lithosai",
    "llmgateway-providers", "llmtr", "lmstudio", "logits", "lowrouter", "lucidquery", "lyceum",
    "lynkr", "mallard", "meganova", "melious", "merge-gateway", "mixlayer", "moark", "modal",
    "model-oracle-ai", "modelis", "modular", "moneo", "nan", "nearai", "neosmith", "neuralwatt",
    "nodecode", "nokeep", "nova", "oathbreaker", "obscurify", "oci", "ofox", "openreason", "opper",
    "outerlabs", "paraloncloud", "pareto", "pendra", "perplexity-agent", "phala", "phase",
    "pioneer", "poolside", "powerspring", "primalabs", "privatemode-ai", "proxystacks",
    "qihang-ai", "qiniu-ai", "qvac", "rayline", "reflection", "refuseless", "regolo-ai",
    "routing-run", "ruapi", "runcrate", "runinfra", "sagg", "salad-cloud", "sambanova", "sandbase",
    "scx-ai", "sensenova", "sokkan", "sparrowcodes", "stackit", "standardcompute", "steadyrouter",
    "stepping-stone", "subconscious", "submodel", "subq", "superbot-gg", "synthorai",
    "teamorouter", "teapot-router", "tencent-coding-plan", "tencent-token-plan",
    "tencent-token-plan-intl", "tencent-tokenhub", "tensorx", "tenstorrent", "the-grid-ai",
    "therouter", "thinkingmachines", "toapis", "tokengo", "tokenharbor", "tokenify", "tokenlab",
    "tokenrouter", "tokenwatt", "trustedrouter", "umans-ai", "umans-ai-coding-plan", "unbiased",
    "uncensuredai", "unrestricted", "uplinkswitch", "vancine", "verda", "vispark", "vivgrid",
    "wafer.ai", "wallaby", "wally", "watt", "xpersona", "xxapi", "zeldoc", "zerogpu", "zro"
];

/**
 * Index providers that stay a monogram, and why. A slug here has no file that
 * is both its own and recognizable at icon size; drawing something in its place
 * would be a mark nobody published.
 */
export const INDEX_MONOGRAMS: Readonly<Record<string, string>> = {
    "abliteration-ai": "registry file is typeset text in a web font, not a vector mark",
    aigrow: "only a wordmark (5.8:1), unreadable at icon size",
    dinference: "registry file is a generic Lucide terminal icon, not a brand mark",
    "hpc-ai": "only a raster wordmark (4.5:1), unreadable at icon size",
    impossibl: "registry file is a plain rectangle, which reads as a broken image",
    kenari: "registry file is a typeset letter in a web font, not a vector mark",
    "kuae-cloud-coding-plan": "registry files Zhipu's mark under it, not Moore Threads'",
    morph: "no file in the registry; the vendor site refuses automated requests",
    munito: "only a 33x5 pixel wordmark, unreadable at icon size",
    "munito-eu": "only a 33x5 pixel wordmark, unreadable at icon size",
    sakana: "no file in the registry, nor in any vector registry or on its site",
    "scnet-token-plan": "only a wordmark (4.4:1), unreadable at icon size",
    trustedtokens: "only a wordmark (3.4:1), unreadable at icon size"
};

export const PROVIDER_LOGO_FILES: Readonly<Record<string, ProviderLogoFile>> = {
    ...Object.fromEntries(
        INDEX_MASKED.map((slug) => [slug, { src: `${INDEX_DIR}/${slug}.svg`, ink: "mask" }])
    ),
    // Multi-ink gray: a mask loses its detail and the bare image is under 3:1
    // on light (2.6:1 even on white), so it sits on a dark chip (about 6:1).
    "302ai": { src: `${INDEX_DIR}/302ai.svg`, ink: "chip" },
    // A full-color tile in the registry, so it is shown as it is.
    "atomic-chat": { src: `${INDEX_DIR}/atomic-chat.svg`, ink: "image" },
    // AMD's own token service, drawn with the registry's AMD file.
    "amd-tokenlab": { src: `${INDEX_DIR}/amd.svg`, ink: "mask" },
    // Simple Icons (CC0), one file each: `perplexity`, `ibm`, `databricks`, `sap`,
    // `infomaniak`, `neon`, `bytedance`. The index names IBM's watsonx and SAP's
    // AI Core by product, and the makers on the routers' lists use the company.
    perplexity: { src: "/logos/providers/perplexity.svg", ink: "mask" },
    ibm: { src: "/logos/providers/ibm.svg", ink: "mask" },
    watsonx: { src: "/logos/providers/ibm.svg", ink: "mask" },
    "ibm-granite": { src: "/logos/providers/ibm.svg", ink: "mask" },
    databricks: { src: "/logos/providers/databricks.svg", ink: "mask" },
    sap: { src: "/logos/providers/sap.svg", ink: "mask" },
    "sap-ai-core": { src: "/logos/providers/sap.svg", ink: "mask" },
    infomaniak: { src: "/logos/providers/infomaniak.svg", ink: "mask" },
    neon: { src: "/logos/providers/neon.svg", ink: "mask" },
    bytedance: { src: "/logos/providers/bytedance.svg", ink: "mask" },
    "bytedance-seed": { src: "/logos/providers/bytedance.svg", ink: "mask" },
    // theSVG via Iconify (MIT), one file each: `ai2` (Ai2, Allen Institute for
    // AI), `tencent`, `flux` (Black Forest Labs).
    allenai: { src: "/logos/providers/allenai.svg", ink: "mask" },
    tencent: { src: "/logos/providers/tencent.svg", ink: "mask" },
    "black-forest-labs": { src: "/logos/providers/black-forest-labs.svg", ink: "mask" },
    // Speech providers. Simple Icons (CC0), `elevenlabs.svg`.
    elevenlabs: { src: "/logos/providers/elevenlabs.svg", ink: "mask" },
    // Simple Icons (CC0), `deepgram.svg`.
    deepgram: { src: "/logos/providers/deepgram.svg", ink: "mask" },
    // theSVG via Iconify (MIT), `thesvg:assemblyai`.
    assemblyai: { src: "/logos/providers/assemblyai.svg", ink: "mask" },
    // gladia.io/favicon.svg: their white mark on its own black tile.
    gladia: { src: "/logos/providers/gladia.svg", ink: "image" },
    // The touch icon rev.ai serves (webclip_rev.ai.png), resized to 128 px.
    revai: { src: "/logos/providers/revai.webp", ink: "image" },
    // gilbarbara/logos via Iconify (CC0), `logos:fal-icon`.
    fal: { src: "/logos/providers/fal.svg", ink: "mask" }
};
