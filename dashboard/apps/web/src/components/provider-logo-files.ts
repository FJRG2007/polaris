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
    "abacus",
    "abliteratedllm",
    "above",
    "adaption",
    "adzuki",
    "agentrouter",
    "ai-router",
    "aiand",
    "aihubmix",
    "aimlapi",
    "ainetcafe",
    "aipg",
    "aistupidlevel",
    "aixy",
    "aki-io",
    "ambient",
    "amd",
    "anonrouter",
    "apiko",
    "augure",
    "auriko",
    "autarcho",
    "bailing",
    "bee",
    "blueclaw",
    "bothub",
    "boundless",
    "bumo",
    "byteplus",
    "cedarllm",
    "cheapaimodel",
    "cheapest-token",
    "cheapllm",
    "claudinio",
    "cloudcode",
    "cloudferro-sherlock",
    "concentrate",
    "confidential-ai",
    "coralbricks",
    "crossmodel",
    "daoxe",
    "dothoosh",
    "doubleword",
    "drun",
    "ebcloud",
    "echo",
    "empiriolabs",
    "engy",
    "entrim",
    "evroc",
    "ezkielyna",
    "fiftyx",
    "fortytwo",
    "freemodel",
    "frequency",
    "frogbot",
    "gisoo",
    "gnani",
    "graphn",
    "greenpt",
    "hopper",
    "hostinger-router",
    "huawei-maas",
    "hubris",
    "humain",
    "hyper",
    "inceptron",
    "inco",
    "infer",
    "inferall",
    "inference",
    "inference-coop",
    "inferenceapis",
    "inferris",
    "infersia",
    "inferx",
    "isoquant",
    "iteracompute",
    "jalapeno",
    "jiekou",
    "joingonka",
    "jzstoken",
    "keln",
    "kitani",
    "klavo",
    "klokintegration",
    "korouter",
    "kosmik",
    "kunavo",
    "liquid",
    "lithosai",
    "llmgateway-providers",
    "llmtr",
    "lmstudio",
    "logits",
    "lowrouter",
    "lucidquery",
    "lyceum",
    "lynkr",
    "mallard",
    "meganova",
    "melious",
    "merge-gateway",
    "mixlayer",
    "moark",
    "modal",
    "model-oracle-ai",
    "modelis",
    "modular",
    "moneo",
    "nan",
    "nearai",
    "neosmith",
    "neuralwatt",
    "nodecode",
    "nokeep",
    "nova",
    "oathbreaker",
    "obscurify",
    "oci",
    "ofox",
    "openreason",
    "opper",
    "outerlabs",
    "paraloncloud",
    "pareto",
    "pendra",
    "perplexity-agent",
    "phala",
    "phase",
    "pioneer",
    "poolside",
    "powerspring",
    "primalabs",
    "privatemode-ai",
    "proxystacks",
    "qihang-ai",
    "qiniu-ai",
    "qvac",
    "rayline",
    "reflection",
    "refuseless",
    "regolo-ai",
    "routing-run",
    "ruapi",
    "runcrate",
    "runinfra",
    "sagg",
    "salad-cloud",
    "sambanova",
    "sandbase",
    "scx-ai",
    "sensenova",
    "sokkan",
    "sparrowcodes",
    "stackit",
    "standardcompute",
    "steadyrouter",
    "stepping-stone",
    "subconscious",
    "submodel",
    "subq",
    "superbot-gg",
    "synthorai",
    "teamorouter",
    "teapot-router",
    "tencent-coding-plan",
    "tencent-token-plan",
    "tencent-token-plan-intl",
    "tencent-tokenhub",
    "tensorx",
    "tenstorrent",
    "the-grid-ai",
    "therouter",
    "thinkingmachines",
    "toapis",
    "tokengo",
    "tokenharbor",
    "tokenify",
    "tokenlab",
    "tokenrouter",
    "tokenwatt",
    "trustedrouter",
    "umans-ai",
    "umans-ai-coding-plan",
    "unbiased",
    "uncensuredai",
    "unrestricted",
    "uplinkswitch",
    "vancine",
    "verda",
    "vispark",
    "vivgrid",
    "wafer.ai",
    "wallaby",
    "wally",
    "watt",
    "xpersona",
    "xxapi",
    "zeldoc",
    "zenifra",
    "zerogpu",
    "zro"
];

/**
 * Index providers that stay a monogram, and why. A slug here has no file that
 * is both its own and recognizable at icon size; drawing something in its place
 * would be a mark nobody published. Empty: every provider the index listed on
 * 2026-12-13 has a file, from the registry or from its own site.
 */
export const INDEX_MONOGRAMS: Readonly<Record<string, string>> = {};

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
    fal: { src: "/logos/providers/fal.svg", ink: "mask" },
    // Index providers whose registry file is missing, generic or a wordmark,
    // drawn from the icon each one's own site serves (fetched 2026-12-13).
    // abliteration.ai/icon.svg, on its own light tile.
    "abliteration-ai": { src: "/logos/providers/abliteration-ai.svg", ink: "image" },
    // aigrow.gg/assets/brand/apple-touch-icon.png.
    aigrow: { src: "/logos/providers/aigrow.webp", ink: "image" },
    // dinference.com/favicon.png, the green prompt the site uses as its icon.
    dinference: { src: "/logos/providers/dinference.webp", ink: "image" },
    // hpc-ai.com/favicon_en.ico (48 px, the largest it serves).
    "hpc-ai": { src: "/logos/providers/hpc-ai.webp", ink: "image" },
    // impossibl.com/brand/impossibl-icon.png.
    impossibl: { src: "/logos/providers/impossibl.webp", ink: "image" },
    // kenari.id/favicon.svg.
    kenari: { src: "/logos/providers/kenari.svg", ink: "image" },
    // KUAE Cloud is Moore Threads': the triangle of its logo (Wikimedia
    // Commons, `Moore Threads logo.png`), cut from the lockup, white made clear.
    "kuae-cloud-coding-plan": { src: "/logos/providers/kuae-cloud.webp", ink: "image" },
    // morphllm.com/favicon.ico (48 px, the largest it serves). Its lime is
    // under 2:1 on a light page, so the single ink follows the theme.
    morph: { src: "/logos/providers/morph.webp", ink: "mask" },
    // munito.ai/favicon.svg, for both regions.
    munito: { src: "/logos/providers/munito.svg", ink: "image" },
    "munito-eu": { src: "/logos/providers/munito.svg", ink: "image" },
    // sakana.ai/favicon.ico (48 px, the largest it serves).
    sakana: { src: "/logos/providers/sakana.webp", ink: "image" },
    // The icon www.scnet.cn serves (sites/isclogo?logoType=ico, 48 px). Its
    // red is under 3:1 on a dark page, so the single ink follows the theme.
    "scnet-token-plan": { src: "/logos/providers/scnet.webp", ink: "mask" },
    // trustedtokens.eu/favicon.svg, on its own dark tile.
    trustedtokens: { src: "/logos/providers/trustedtokens.svg", ink: "image" },
    // meragpt.com/assets/favicon.svg, on its own dark tile.
    meragpt: { src: "/logos/providers/meragpt.svg", ink: "image" },
    // respan.ai/icon-192.png, on its own white tile.
    respan: { src: "/logos/providers/respan.webp", ink: "image" },
    // saygm.com/favicon.svg, on its own yellow tile.
    saygm: { src: "/logos/providers/saygm.svg", ink: "image" },
    // The makers Add connection groups an agent's ways under when no provider
    // carries the maker's name: each one's own mark, not its agent's.
    // Simple Icons (CC0), `sourcegraph.svg`.
    sourcegraph: { src: "/logos/providers/sourcegraph.svg", ink: "mask" },
    // cognition.ai/icon.svg.
    cognition: { src: "/logos/providers/cognition.svg", ink: "mask" },
    // earendil.com/static/favicon/square.svg.
    earendil: { src: "/logos/providers/earendil.svg", ink: "mask" },
    // block.xyz/apple-touch-icon-reskin.png.
    block: { src: "/logos/providers/block.webp", ink: "mask" },
    // augmentcode.com/favicon.svg.
    augmentcode: { src: "/logos/providers/augment-code.svg", ink: "mask" },
    // charm.sh/touchicon_180w.png, a tile of its own.
    charm: { src: "/logos/providers/charm.webp", ink: "image" },
    // all-hands.dev/favicon.svg, on its own tile.
    allhandsai: { src: "/logos/providers/all-hands.svg", ink: "image" },
    // celeris.ai/favicon-32.png (fetched 2027-01-01).
    celeris: { src: "/logos/providers/celeris.webp", ink: "chip" },
    // cometapi.com/apple-touch-icon.png (fetched 2027-01-01).
    cometapi: { src: "/logos/providers/cometapi.webp", ink: "image" },
    // eurouter.ai/favicon.ico (fetched 2027-01-01).
    eurouter: { src: "/logos/providers/eurouter.webp", ink: "image" },
    // kymaapi.com/apple-icon.png (fetched 2027-01-01).
    kyma: { src: "/logos/providers/kyma.webp", ink: "image" },
    // libertai.io/favicon.ico (fetched 2027-01-01).
    libertai: { src: "/logos/providers/libertai.webp", ink: "image" },
    // neosantara.xyz/apple-touch-icon.png (fetched 2027-01-01).
    neosantara: { src: "/logos/providers/neosantara.webp", ink: "image" },
    // api.onysoft.com/assets/images/favicon-bulut.png (fetched 2027-01-01).
    onysoft: { src: "/logos/providers/onysoft.webp", ink: "image" },
    // parasail.io/favicon.svg (fetched 2027-01-01).
    parasail: { src: "/logos/providers/parasail.svg", ink: "image" },
    // ppio.com/favicon.ico (fetched 2027-01-01).
    ppio: { src: "/logos/providers/ppio.webp", ink: "image" },
    // prisminference.com/favicon.ico (fetched 2027-01-01).
    prism: { src: "/logos/providers/prism.webp", ink: "image" },
    // publicai.co/logo-mark.png (fetched 2027-01-01).
    publicai: { src: "/logos/providers/publicai.webp", ink: "image" },
    // routerplex.com/icon.svg (fetched 2027-01-01).
    routerplex: { src: "/logos/providers/routerplex.svg", ink: "image" },
    // sailresearch.com/favicon.ico (fetched 2027-01-01).
    sail: { src: "/logos/providers/sail.webp", ink: "image" },
    // sst.dev/favicon.svg, in its own orange.
    sst: { src: "/logos/providers/sst.svg", ink: "image" }
};
