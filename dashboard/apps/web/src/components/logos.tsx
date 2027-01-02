/**
 * Brand logos for integrations, as inline SVG (each vendor's official mark) so
 * they inherit color via `currentColor` and ship with no external requests. Add
 * a new mark here when adding an integration.
 */

import { MESSAGING_MARKS } from "@/components/messaging-logos";
import { cn } from "@polaris/ui";
import { initialsInk, tintFor } from "@polaris/core";
import { AudioLines, Blocks, Globe, Mails, Satellite, Server } from "lucide-react";
import { DymoMark } from "./dymo-mark";
import * as brand from "./brand-icons";
import { AppleMark } from "@polaris/ui/account-downloads/client-marks";
import type { ComponentType } from "react";
import { AGENT_CLIS } from "@polaris/core";
import { SIGNIN_PREFIX } from "@/lib/agents/agent-signins";
import { SPEECH_PROVIDER_SEEDS } from "@/lib/integrations/speech-providers";
import * as models from "./model-marks";
import * as email from "./email-marks";
import { PROVIDER_LOGO_FILES } from "./provider-logo-files";
import { isChatgptPlanProvider, isClaudePlanProvider } from "@/lib/polar/chatgpt-plan/accounts";
import themed from "./agent-logo.module.css";

/** The Models catalog, keyed by its integration slug. Kept as a map because that
 *  list grows with every provider a run can be handed a key for. */
const MODEL_MARKS: Record<string, ComponentType<{ className?: string }>> = {
    anthropic: models.AnthropicMark,
    openai: models.OpenAiMark,
    "google-ai": models.GeminiMark,
    xai: models.XaiMark,
    deepseek: models.DeepSeekMark,
    moonshot: models.MoonshotMark,
    groq: models.GroqMark,
    cerebras: models.CerebrasMark,
    openrouter: models.OpenRouterMark,
    // The seeded tail. A slug missing here is drawn as its monogram, which is
    // the honest answer for a provider whose mark could not be sourced.
    mistral: models.MistralMark,
    cohere: models.CohereMark,
    zai: models.ZaiMark,
    // Zhipu's mainland platform is the same company as Z.AI, and Workers AI is
    // Cloudflare's: each draws its owner's mark.
    zhipu: models.ZaiMark,
    "cloudflare-workers-ai": brand.CloudflareMark,
    minimax: models.MiniMaxMark,
    // The index files each of these under its host's slug; the mark is the
    // maker's (Moonshot, Qwen) or the cloud's (Azure is Microsoft's, Vertex's
    // Claude is Anthropic's, the AI Gateway is Cloudflare's).
    moonshotai: models.MoonshotMark,
    qwen: models.QwenMark,
    "google-vertex-anthropic": models.AnthropicMark,
    "azure-cognitive-services": brand.MicrosoftMark,
    "cloudflare-ai-gateway": brand.CloudflareMark,
    amazon: brand.AwsMark,
    llama: models.MetaMark,
    alibaba: models.AlibabaCloudMark,
    upstage: models.UpstageMark,
    inception: models.InceptionMark,
    arcee: models.ArceeMark,
    longcat: models.LongCatMark,
    "stepfun-ai": models.StepFunMark,
    xiaomi: models.XiaomiMimoMark,
    volcengine: models.VolcengineMark,
    modelscope: models.ModelScopeMark,
    togetherai: models.TogetherAiMark,
    "fireworks-ai": models.FireworksMark,
    deepinfra: models.DeepInfraMark,
    nebius: models.NebiusMark,
    huggingface: models.HuggingFaceMark,
    nvidia: models.NvidiaMark,
    baseten: models.BasetenMark,
    "ollama-cloud": models.OllamaMark,
    siliconflow: models.SiliconFlowMark,
    "novita-ai": models.NovitaMark,
    scaleway: models.ScalewayMark,
    ovhcloud: models.OvhMark,
    wandb: models.WeightsAndBiasesMark,
    friendli: models.FriendliMark,
    hetzner: models.HetznerMark,
    vultr: models.VultrMark,
    crusoe: models.CrusoeMark,
    kilo: models.KiloMark,
    poe: models.PoeMark,
    "amazon-bedrock": models.AwsMark,
    azure: models.AzureMark,
    "google-vertex": models.GoogleCloudMark,
    "snowflake-cortex": models.SnowflakeMark,
    digitalocean: models.DigitalOceanMark,
    opencode: models.OpenCodeMark,
    "opencode-go": models.OpenCodeMark,
    "cline-pass": models.ClineMark,
    numes: models.NumesMark,
    // The public index files some vendors more than once - a region, a coding
    // plan, a token plan - under slugs of their own. Each is the same company
    // as a provider above and draws its mark, as Zhipu draws Z.AI's.
    "alibaba-cn": models.AlibabaCloudMark,
    "alibaba-coding-plan": models.AlibabaCloudMark,
    "alibaba-coding-plan-cn": models.AlibabaCloudMark,
    "alibaba-token-plan": models.AlibabaCloudMark,
    "alibaba-token-plan-cn": models.AlibabaCloudMark,
    "minimax-cn": models.MiniMaxMark,
    "minimax-cn-coding-plan": models.MiniMaxMark,
    "minimax-coding-plan": models.MiniMaxMark,
    "moonshotai-cn": models.MoonshotMark,
    "siliconflow-cn": models.SiliconFlowMark,
    stepfun: models.StepFunMark,
    "stepfun-ai-step-plan": models.StepFunMark,
    "stepfun-step-plan": models.StepFunMark,
    "volcengine-coding-plan": models.VolcengineMark,
    "xiaomi-token-plan-ams": models.XiaomiMimoMark,
    "xiaomi-token-plan-cn": models.XiaomiMimoMark,
    "xiaomi-token-plan-sgp": models.XiaomiMimoMark,
    "zai-coding-plan": models.ZaiMark,
    zhipuai: models.ZaiMark,
    "zhipuai-coding-plan": models.ZaiMark,
    meta: models.MetaMark,
    // The gateway is not a provider, but it is a thing with a name and a mark,
    // and it sits in the same list.
    enigma: brand.EnigmaMark
};

interface LogoProps {
    className?: string;
    /** Render in the brand color instead of currentColor. */
    brand?: boolean;
}

export function VirusTotalLogo({ className = "size-6", brand }: LogoProps) {
    return (
        <svg
            role="img"
            viewBox="0 0 24 24"
            xmlns="http://www.w3.org/2000/svg"
            className={cn("shrink-0", className)}
            fill={brand ? "#394EFF" : "currentColor"}
            aria-hidden="true"
        >
            <path d="M10.87 12L0 22.68h24V1.32H0zm10.73 8.52H5.28l8.637-8.448L5.28 3.48H21.6z" />
        </svg>
    );
}

/**
 * A single-ink mark served as a file: the file is used as a mask and filled
 * with `currentColor` like every vector mark beside it, so a black mark on
 * nothing does not vanish on the dark surface.
 */
function MaskMark({ src, className }: { src: string; className?: string }) {
    const mask = `url(${src}) center / contain no-repeat`;
    return (
        <span
            aria-hidden="true"
            style={{ mask, WebkitMask: mask }}
            className={cn("inline-block shrink-0 bg-current", className)}
        />
    );
}

/**
 * A multi-ink mark too faint for one of the themes, drawn on a fixed dark
 * backdrop of its own. The chip fills the box the caller sizes, and the mark
 * sits inside it, so it lines up with every mark beside it in any theme.
 */
function ChipMark({ src, className }: { src: string; className?: string }) {
    return (
        <span
            aria-hidden="true"
            data-chip=""
            className={cn(
                "inline-flex shrink-0 items-center justify-center rounded-[22%] bg-[#171717] p-[12%] ring-1 ring-white/10",
                className
            )}
        >
            <img src={src} alt="" className="size-full object-contain" />
        </span>
    );
}

/**
 * PETKIT's own icon, as their site serves it (petkit.com, `PETKIT_Icon_Logo.png`),
 * re-encoded as lossless WebP. Not in any vector registry. It is a black mark on
 * nothing, so it is drawn as a mask.
 */
function PetkitMark({ className }: { className?: string }) {
    return <MaskMark src="/logos/petkit.webp" className={className} />;
}

/**
 * Every service that has a mark, by the slug the integration is registered under.
 *
 * A map rather than a run of comparisons: the ones that were missing from that run
 * - Microsoft and Dropbox among them - drew the generic block instead, on cards
 * whose whole job is to be recognized at a glance.
 */
const SERVICE_MARKS: Record<string, ComponentType<{ className?: string }>> = {
    github: brand.GitHubMark,
    // As the Copilot CLI's own mark below: GitHub's, which follows the theme.
    "github-copilot": brand.GitHubMark,
    google: brand.GoogleMark,
    microsoft: brand.MicrosoftMark,
    dropbox: brand.DropboxMark,
    steam: brand.SteamMark,
    epic: brand.EpicGamesMark,
    discord: brand.DiscordMark,
    spotify: brand.SpotifyMark,
    lastfm: brand.LastfmMark,
    deepl: brand.DeepLMark,
    "google-translate": brand.GoogleTranslateMark,
    cloudflare: brand.CloudflareMark,
    ngrok: brand.NgrokMark,
    tailscale: brand.TailscaleMark,
    giphy: brand.GiphyMark,
    krisp: brand.KrispMark,
    // Apple's own mark, as the downloads page draws it for iOS.
    "apple-push": AppleMark,
    dymo: DymoMark,
    nuki: brand.NukiMark,
    tplink: brand.TpLinkMark,
    shelly: brand.ShellyMark,
    philipshue: brand.PhilipsHueMark,
    ikea: brand.IkeaMark,
    homeassistant: brand.HomeAssistantMark,
    mqtt: brand.MqttMark,
    matter: brand.MatterMark,
    // Not a brand: the imagery may come from several providers, so a plain satellite.
    "satellite-imagery": Satellite,
    // Several DNS hosts behind one card, each drawn with its own mark inside.
    "dns-accounts": Globe,
    // MyInstants publishes no brand kit, so a plain sound mark rather than a made-up logo.
    myinstants: AudioLines,
    petkit: PetkitMark,
    vercel: brand.VercelMark,
    railway: brand.RailwayMark,
    aws: brand.AwsMark,
    // Email senders. "smtp" is any server, so it is drawn as one rather than as a
    // brand; "polaris-mail" is Polaris's own mail server, drawn as that app's icon.
    resend: email.ResendMark,
    brevo: email.BrevoMark,
    mailjet: email.MailjetMark,
    ses: email.SesMark,
    smtp: Server,
    "polaris-mail": Mails,
    // Messaging channels (Integrations > Messaging), drawn as their platform.
    ...MESSAGING_MARKS
};

/**
 * The ones whose logo is a picture rather than a shape.
 *
 * A vendor that publishes only a full-colour mark cannot be drawn in
 * `currentColor` without becoming a silhouette of itself, so its own file is
 * served from `public/` instead. Kept apart from the marks above so it is
 * obvious which kind each integration is - and so a slug that has neither is
 * one line to spot.
 */
const SERVICE_IMAGES: Record<string, string> = {
    duckdns: "/logos/duckdns.webp",
    minecraft: "/logos/minecraft.webp",
    tenor: "/logos/tenor.webp",
    criminalip: "/logos/criminalip.webp",
    // Simple Icons 13.21.0 `gitlab.svg` (CC0), in GitLab's own orange.
    gitlab: "/logos/gitlab.svg",
    // Simple Icons 13.21.0 `gitea.svg` (CC0), in Gitea's own green.
    gitea: "/logos/gitea.svg",
    // Simple Icons 13.21.0 `bitbucket.svg` (CC0), in the lighter of Atlassian's two
    // blues: the darker one is lost on a dark surface.
    bitbucket: "/logos/bitbucket.svg",
    // Simple Icons 13.21.0 `porkbun.svg` (CC0), in Porkbun's own pink.
    porkbun: "/logos/porkbun.svg",
    // Tuya publish no vector mark anywhere that is theirs to take one from, so
    // this is their own icon file. One flat brand orange on nothing, which is why
    // it reads on both surfaces without being touched.
    tuya: "/logos/tuya.webp",
    // SwitchBot's own wordmark, as their site serves it (switch-bot.com). Not in
    // any vector registry; their single brand red reads on both surfaces.
    switchbot: "/logos/switchbot.svg",
    // LG's mark as a CC0 vector, in the brand color LG's own brand pages give
    // for it (A50034). LG's trademark, shown only to name the make.
    lg: "/logos/lg.svg",
    // Tapo's own wordmark, the file tapo.com's header draws
    // (static.tapo.com/res/new-home/tapo.svg), with only its layer ids taken
    // out. Not in any vector registry. One flat brand blue (0069BF) that reads
    // on both surfaces. TP-Link's trademark, shown only to name the make.
    tapo: "/logos/tapo.svg",
    // The GREE+ app's own icon, the mark a Gree owner sees on their phone and the
    // one they look for in the list: Gree's corporate emblem is a different
    // shape. Taken from the app's Google Play listing (com.gree.greeplus,
    // published by Gree Electric Appliances, Inc. of Zhuhai), resized to 256 px
    // and re-encoded as WebP, colors untouched. Gree's trademark, shown only to
    // name the make. A full-colour tile on its own blue, so it reads on both
    // surfaces as it is.
    gree: "/logos/gree.webp",
    // The Philips shield as Philips publish it in their 2019 annual report
    // (Wikimedia Commons, "Philips shield (2013).svg", public domain), editor
    // metadata stripped. Not in any icon registry; the wordmark is unreadable
    // at icon size. Their blue, with the stars and waves in white.
    philips: "/logos/philips.svg",
    // Midea's wordmark as Midea Group publish it (Wikimedia Commons,
    // "Midea.svg", public domain, sourced from global.midea.com), reduced to
    // the two wordmark paths that file draws - its unused symbols and editor
    // metadata stripped. Not in any icon registry. Their single sky blue reads on
    // both surfaces. Also the mark of the Comfee units Midea makes.
    midea: "/logos/midea.svg",
    // Google TV and Roku from Simple Icons (CC0 vectors), each filled with the
    // brand color that registry records. Their owners' trademarks, shown only to
    // name the make.
    googletv: "/logos/googletv.svg",
    roku: "/logos/roku.svg"
};

/**
 * Catalog providers drawn from the vendor's own file, under
 * `/logos/providers/<slug>`. `mask` is a single-ink mark, filled with
 * `currentColor` (`MaskMark`) so it reads on both themes; `image` is a
 * full-colour mark, or one on a tile of its own, that reads on both as it is;
 * `chip` is a multi-ink mark drawn on a dark backdrop of our own (`ChipMark`)
 * because it is too faint on one of the themes.
 * Bitmaps are resized to at most 256 px and re-encoded as WebP, colors
 * untouched; SVGs have only comments and sizing attributes removed. Each mark
 * is its owner's trademark, shown only to name the provider.
 */
const PROVIDER_FILES: Record<string, { src: string; ink: "mask" | "image" | "chip" }> = {
    // The keys mark in venice.ai's own header (drawn in currentColor there).
    venice: { src: "/logos/providers/venice.svg", ink: "mask" },
    // coarena.ai/icon.svg, the site's favicon.
    coarena: { src: "/logos/providers/coarena.svg", ink: "mask" },
    // berget.ai/logos/symbol-black.svg, the symbol the site serves as its icon.
    berget: { src: "/logos/providers/berget.svg", ink: "mask" },
    // ZenMux's icon as zenmux.ai links it (cdn.marmot-cloud.com, big-logo.svg).
    zenmux: { src: "/logos/providers/zenmux.svg", ink: "mask" },
    // sarvam.ai/favicon.svg.
    sarvam: { src: "/logos/providers/sarvam.svg", ink: "mask" },
    // theSVG via Iconify (MIT), `thesvg:aionlabs`: the head aionlabs.ai uses
    // as its icon.
    aion: { src: "/logos/providers/aion.svg", ink: "mask" },
    // theSVG via Iconify (MIT), `thesvg:pollinations`: the flower
    // pollinations.ai uses as its icon.
    pollinations: { src: "/logos/providers/pollinations.svg", ink: "mask" },
    // tinfoil.sh/icon-light.png, the site's favicon.
    tinfoil: { src: "/logos/providers/tinfoil.webp", ink: "mask" },
    // llmgateway.io/favicon/apple-touch-icon.png.
    llmgateway: { src: "/logos/providers/llmgateway.webp", ink: "mask" },
    // The apple-touch icon Eden AI's docs serve (edenai.co/docs, Mintlify favicon).
    edenai: { src: "/logos/providers/edenai.webp", ink: "mask" },
    // io.net/icons/favicon-source.svg, on its own white tile.
    "io-net": { src: "/logos/providers/io-net.svg", ink: "image" },
    // synthetic.new/favicon.svg, on its own white tile.
    synthetic: { src: "/logos/providers/synthetic.svg", ink: "image" },
    // fastrouter.ai/images/homepage/fastrouter-logo.svg.
    fastrouter: { src: "/logos/providers/fastrouter.svg", ink: "image" },
    // unorouter.com/images/logo/logo.svg.
    unorouter: { src: "/logos/providers/unorouter.svg", ink: "image" },
    // Baidu AI Cloud, which Qianfan is part of: theSVG via Iconify (MIT),
    // `thesvg-color:baiducloud`, the hexagon cloud.baidu.com serves as its
    // favicon.
    qianfan: { src: "/logos/providers/qianfan.svg", ink: "image" },
    // chutes.ai/apple-icon.png.
    chutes: { src: "/logos/providers/chutes.webp", ink: "image" },
    // requesty.ai/icon.png.
    requesty: { src: "/logos/providers/requesty.webp", ink: "image" },
    // nano-gpt.com/favicon/android-chrome-512x512.png.
    "nano-gpt": { src: "/logos/providers/nano-gpt.webp", ink: "image" },
    // helicone.ai/favicon.ico (its 256 px frame).
    helicone: { src: "/logos/providers/helicone.webp", ink: "image" },
    // The Logo256.png anyapi.ai links as its touch icon.
    anyapi: { src: "/logos/providers/anyapi.webp", ink: "image" },
    // orcarouter.ai/orca-logo-classic.png.
    orcarouter: { src: "/logos/providers/orcarouter.webp", ink: "image" },
    // cortecs.ai/favicon.ico (its 48 px frame).
    cortecs: { src: "/logos/providers/cortecs.webp", ink: "image" },
    // llm7.io/favicons/apple-touch-icon.png.
    llm7: { src: "/logos/providers/llm7.webp", ink: "image" },
    // aihorde.net/apple-touch-icon.png.
    aihorde: { src: "/logos/providers/aihorde.webp", ink: "image" },
    // free.ai/static/img/icon-192.png, its touch icon.
    "free-ai": { src: "/logos/providers/free-ai.webp", ink: "image" },
    // platform.experientiallabs.ai/icon.svg, its own favicon.
    experiential: { src: "/logos/providers/experiential.svg", ink: "image" },
    // cantrustai.xyz/apple-touch-icon.png.
    cantrustai: { src: "/logos/providers/cantrustai.webp", ink: "image" },
    // routeway.ai/favicon.ico (its 400 px frame).
    routeway: { src: "/logos/providers/routeway.webp", ink: "image" },
    // api.navy's favicon. The site answers automated requests 403, so it was
    // read through Google's favicon service (s2/favicons?domain=api.navy).
    navy: { src: "/logos/providers/navy.webp", ink: "image" },
    // sea-lion.ai's site icon (wp-content/uploads/2024/08/purple_sealion-64x64-1.png).
    sealion: { src: "/logos/providers/sealion.webp", ink: "image" },
    // agnes-ai.com/images/biglogo.png, the site's icon.
    agnes: { src: "/logos/providers/agnes.webp", ink: "image" },
    // The icon reka.ai serves (its Framer site's favicon image).
    reka: { src: "/logos/providers/reka.webp", ink: "image" },
    // gmicloud.ai/favicon.ico (its 256 px frame).
    gmicloud: { src: "/logos/providers/gmicloud.webp", ink: "image" },
    // The Spark icon xinghuo.xfyun.cn serves (spark-icon.ico, 32 px: the
    // largest it publishes).
    xfyun: { src: "/logos/providers/xfyun.webp", ink: "image" },
    // oneaiapikey.com/favicon.svg, on its own dark tile.
    oneaiapikey: { src: "/logos/providers/oneaiapikey.svg", ink: "image" }
};

/** Index slugs that are a coding agent's own vendor, drawn as that agent. */
const PROVIDER_AGENTS: Record<string, string> = {
    commandcode: "command-code",
    // Makers whose agent wears the maker's own mark: Droid's file is Factory's
    // favicon, Prime Intellect's and Oh My Pi's agents carry the company's mark,
    // and Hermes's portrait is Nous Research's favicon.
    factory: "droid",
    primeintellect: "prime-agent",
    ohmypi: "omp",
    nousresearch: "hermes",
    prime: "prime-agent",
    "kimi-code-plan-cn": "kimi",
    "kimi-code-plan-global": "kimi"
};

/**
 * The initials a provider with no mark here is drawn as.
 *
 * The fallback for a provider or agent whose official mark could not be sourced
 * from the vendor or a vector registry, and for anything custom. A shape drawn
 * to look like the vendor's logo would be a trademark nobody recognizes, which
 * is worse than an honest set of letters. The tile is tinted from the slug by
 * the same function that colors a face with no photo, so two of them in a list
 * are tellable apart before the letters are read.
 *
 * The first letters of the first two words, or the first two letters when there
 * is only one word. Punctuation is not a word: "Z.AI" is ZA, not Z-dot.
 */
export function providerInitials(name: string): string {
    const words = name.split(/[^A-Za-z0-9]+/).filter(Boolean);
    const letters =
        words.length > 1
            ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}`
            : (words[0] ?? "").slice(0, 2);
    return letters.toUpperCase() || "??";
}

function ProviderMonogram({
    slug,
    name,
    className
}: {
    slug: string;
    name: string;
    className?: string;
}) {
    return (
        <span
            aria-hidden="true"
            data-monogram=""
            style={{ backgroundColor: tintFor(slug), color: initialsInk(tintFor(slug)) }}
            // The size class is both the minimum and the maximum, as it is for
            // every mark beside it: a flex row short of room may not take the
            // space off the icon. text-[0.5em] keeps the letters inside the tile
            // at whatever size the caller asked for.
            className={cn(
                "inline-flex shrink-0 items-center justify-center rounded-[0.25em] text-[0.5em] font-semibold leading-none",
                className
            )}
        >
            {providerInitials(name)}
        </span>
    );
}

/** The name a router files a maker's models under (`zai-org/glm-5`,
 *  `deepseek-ai/...`) when it is not the maker's slug here: the same company,
 *  so the same mark. */
const MAKER_ALIASES: Record<string, string> = {
    "zai-org": "zai",
    "z-ai": "zai",
    "deepseek-ai": "deepseek",
    "meta-llama": "meta",
    "meta-models": "meta",
    mistralai: "mistral",
    minimaxai: "minimax",
    "x-ai": "xai",
    xiaomimimo: "xiaomi",
    fireworks: "fireworks-ai",
    "together-ai": "togetherai",
    "google-ai-studio": "google-ai",
    "aws-bedrock": "amazon-bedrock",
    // OpenCode Zen's free tier.
    "opencode-free": "opencode",
    coherelabs: "cohere",
    novita: "novita-ai",
    nanogpt: "nano-gpt",
    "aion-labs": "aion",
    rekaai: "reka",
    "reka-ai": "reka",
    "fal-ai": "fal",
    bfl: "black-forest-labs",
    abacusai: "abacus",
    liquidai: "liquid",
    regolo: "regolo-ai",
    "meganova-ai": "meganova",
    "primalabs-ai": "primalabs",
    "inference-net": "inference",
    "inference.net": "inference"
};

/** The key a slug is looked up by: every map is lowercase, and a router's
 *  maker prefix is not always (`Qwen/...`, `MiniMaxAI/...`, `~google/...`). */
function logoKey(slug: string): string {
    const key = slug.toLowerCase().replace(/^~/, "");
    // A plan's provider id carries the account it is, one mark for all of them.
    if (isClaudePlanProvider(key)) return "anthropic";
    if (isChatgptPlanProvider(key)) return "openai";
    return MAKER_ALIASES[key] ?? key;
}

/** Whether this slug has a logo of its own, which is what the catalog test
 *  asks so a new integration cannot ship drawing the generic block. A model
 *  provider from the catalog is drawn as its own monogram from its name,
 *  which the caller passes (`IntegrationLogo`'s `name`), so the browser is never
 *  shipped the catalog to look it up. */
export function hasIntegrationLogo(given: string, name?: string): boolean {
    const slug = logoKey(given);
    return (
        Boolean(name) ||
        slug === "virustotal" ||
        slug in SERVICE_IMAGES ||
        slug in SERVICE_MARKS ||
        slug in MODEL_MARKS ||
        slug in PROVIDER_FILES ||
        slug in PROVIDER_LOGO_FILES ||
        slug in PROVIDER_AGENTS ||
        SPEECH_PROVIDER_SEEDS.some((seed) => seed.slug === slug)
    );
}

/** The logo for a marketplace integration slug: its own mark, a monogram from
 *  `name` for a catalog provider without one, a neutral block otherwise. */
export function IntegrationLogo({
    slug: given,
    name,
    className
}: {
    slug: string;
    name?: string;
    className?: string;
}) {
    const slug = logoKey(given);
    if (slug === "virustotal") return <VirusTotalLogo className={className} brand />;
    // An agent sign-in listed in the keys table. Drawn as the tool it signs in,
    // which is the thing anybody scanning the column recognizes - the credential's
    // own name is a variable nobody has a picture of.
    const agent = AGENT_SIGNIN_MARKS[slug];
    if (agent) return <AgentLogo id={agent.id} label={agent.label} className={className} />;
    const image = SERVICE_IMAGES[slug];
    // object-contain: these are the vendors' own files, and they are not all
    // square. A logo stretched to fill a box is a logo nobody signed off on.
    if (image)
        return <img src={image} alt="" className={cn("shrink-0 object-contain", className)} />;
    const Mark = SERVICE_MARKS[slug] ?? MODEL_MARKS[slug];
    if (Mark) return <Mark className={className} />;
    // The drawn catalog first, then the long tail's files (`provider-logo-files.ts`).
    const file = PROVIDER_FILES[slug] ?? PROVIDER_LOGO_FILES[slug];
    if (file?.ink === "mask") return <MaskMark src={file.src} className={className} />;
    if (file?.ink === "chip") return <ChipMark src={file.src} className={className} />;
    if (file)
        return <img src={file.src} alt="" className={cn("shrink-0 object-contain", className)} />;
    // A coding agent named by its catalog id: a login it keeps on the
    // sessions' machine has no credential of its own to be looked up by.
    const agentId = PROVIDER_AGENTS[slug] ?? slug;
    const tool = AGENT_CLI_LABELS[agentId];
    if (tool) return <AgentLogo id={agentId} label={tool} className={className} />;
    if (name) return <ProviderMonogram slug={slug} name={name} className={className} />;
    const speech = SPEECH_PROVIDER_SEEDS.find((seed) => seed.slug === slug);
    if (speech) return <ProviderMonogram slug={slug} name={speech.name} className={className} />;
    return <Blocks className={className} />;
}

/**
 * The coding agents, by catalog id: each one's official mark where it could be
 * sourced (the vendor's own file or a vector registry), the monogram otherwise.
 * Never a shape drawn to resemble one - an agent missing here has no mark that
 * was found to take, and the monogram is tinted from the id so two of them in a
 * list are tellable apart before the letters are read.
 */
const AGENT_MARKS: Record<string, ComponentType<{ className?: string }>> = {
    claude: models.AnthropicMark,
    codex: models.OpenAiMark,
    gemini: models.GeminiMark,
    copilot: brand.GitHubMark,
    opencode: models.OpenCodeMark,
    cursor: models.CursorMark,
    goose: models.GooseMark,
    qwen: models.QwenMark,
    cline: models.ClineMark,
    openhands: models.OpenHandsMark,
    openclaw: models.OpenClawMark
};

/** Coding agents drawn from an image file: Amp's and Factory's own favicons,
 *  and the marks Agent Orchestrator (Apache-2.0) ships for the agents it runs,
 *  under `/logos/agents` - see docs/agent-catalog.md for each one's source. */
const AGENT_IMAGES: Record<string, string> = {
    amp: "/logos/amp.svg",
    droid: "/logos/factory-droid.svg",
    aider: "/logos/agents/aider.svg",
    crush: "/logos/agents/crush.svg",
    kiro: "/logos/agents/kiro.svg",
    vibe: "/logos/agents/vibe.svg",
    muse: "/logos/agents/muse.svg",
    agy: "/logos/agents/agy.svg",
    kimchi: "/logos/agents/kimchi.svg",
    omp: "/logos/agents/omp.svg",
    "mimo-code": "/logos/agents/mimo-code.svg",
    "minimax-code": "/logos/agents/minimax-code.svg",
    memcode: "/logos/agents/memcode.png",
    hermes: "/logos/agents/hermes.png",
    stakpak: "/logos/agents/stakpak.png"
};

/** Coding agents whose mark is a single ink, so it comes in two files: `-dark`
 *  for a dark page and `-light` for a light one. */
const AGENT_THEMED_IMAGES: readonly string[] = [
    "grok",
    "kimi",
    "pi",
    "auggie",
    "continue",
    "devin",
    "kilocode",
    "autohand",
    "prime-agent",
    "fx",
    "codewhale",
    "deepseek-harness",
    "command-code"
];

/** The logo for a coding agent, by its catalog id. `custom` is a tool Polaris
 *  knows nothing about, including what it looks like, so it draws the same
 *  neutral block an unknown integration does. */
export function AgentLogo({
    id,
    label,
    className
}: {
    id: string;
    label: string;
    className?: string;
}) {
    const Mark = AGENT_MARKS[id];
    if (Mark) return <Mark className={className} />;
    const image = AGENT_IMAGES[id];
    if (image)
        return (
            <img
                src={image}
                alt=""
                className={cn("shrink-0 rounded-sm object-contain", className)}
            />
        );
    if (AGENT_THEMED_IMAGES.includes(id))
        return (
            <>
                <img
                    src={`/logos/agents/${id}-dark.svg`}
                    alt=""
                    className={cn("shrink-0 object-contain", themed.onDark, className)}
                />
                <img
                    src={`/logos/agents/${id}-light.svg`}
                    alt=""
                    className={cn("shrink-0 object-contain", themed.onLight, className)}
                />
            </>
        );
    if (id === "custom") return <Blocks className={className} />;
    return <ProviderMonogram slug={id} name={label} className={className} />;
}

/**
 * The sign-in slugs the keys table lists, and which agent each one is drawn as.
 *
 * Built from the catalog rather than written out, so a credential added there
 * is drawn here without anybody remembering to. Keyed by the stored slug, which
 * is what the table has.
 */
/** Each coding agent's name, by catalog id. */
const AGENT_CLI_LABELS: Record<string, string> = Object.fromEntries(
    AGENT_CLIS.map((cli) => [cli.id, cli.label])
);

const AGENT_SIGNIN_MARKS: Record<string, { id: string; label: string }> = Object.fromEntries(
    AGENT_CLIS.flatMap((cli) =>
        cli.credentials.map((credential) => [
            SIGNIN_PREFIX + credential.env.toLowerCase().replace(/_/g, "-"),
            { id: cli.id, label: cli.label }
        ])
    )
);
