/**
 * The model providers beyond the handful with a card written by hand.
 *
 * The nine in the registry itself are the ones most deployments reach for, and
 * each carries its own paragraph. Everything else is a long tail that grows and
 * changes every month, and a hundred hand-written paragraphs is a hundred things
 * to go stale. So the tail is a table: one row per provider, carrying only what
 * is actually specific to it, and the prose around each row is assembled from
 * what kind of thing it is.
 *
 * One table, read three times. It is what the marketplace lists, what the run
 * environment hands a key to, and where a pasted key is checked - three lists
 * that used to be written out separately and could disagree without anything
 * failing until a run asked for a key that was never sent.
 *
 * Every field here is sourced rather than remembered. The environment variable,
 * the model prefix and the documentation link come from the same public index
 * the agent runtimes resolve model ids against (`models.dev`), because the
 * variable an agent CLI reads is not a thing to guess at. A key-creation link is
 * only written down when the page answers, and a check endpoint only when asking
 * it without a key is actually refused - a provider whose model list is public
 * would "verify" every string ever pasted.
 *
 * This table is now the seed of a stored catalog (`provider-catalog.ts`), not
 * the catalog itself: it is written into the database on every boot, beside
 * the providers the public index adds and the ones an operator adds by hand,
 * and the readers read that store. A row here is the curated description of a
 * provider; the store is how there can be thousands of them.
 *
 * The one exception to "the slug is its id in the public index" is a provider
 * the index does not carry (`outsideIndex`, e.g. Coarena): it names its own
 * OpenAI- or Anthropic-compatible endpoint, and the runtimes are handed that.
 */

import type { IntegrationCatalogEntry } from "@/lib/integrations/registry";
import type { ProviderLifecycle } from "@/lib/integrations/provider-record";

/**
 * Whether a provider can be tried without paying, as the screens badge it.
 *
 * Two kinds, because they mean different things to somebody deciding where to
 * point a run: an allowance comes back (a daily or monthly quota that resets),
 * a trial is a one-off grant that runs out and does not return.
 *
 * The note is deliberately short and carries no numbers that move. Quotas are
 * changed by the providers without notice and Polaris has no way to learn that
 * they have; a figure written here is one that will be wrong within months and
 * read as fact anyway. What the badge promises is the shape of the offer, and
 * the provider's own page is where the current numbers live.
 */
export interface FreeTier {
    kind: "free" | "trial";
    /** One line, in the terms the provider itself uses. */
    note: string;
}

/** What a provider is, which is what its description is built out of. `listed`
 *  is a provider the public index carries and nothing more is known about, so
 *  its description claims nothing about whose models it serves. */
export type ProviderKind = "lab" | "host" | "gateway" | "listed";

/** One provider, as the three lists that read this need it. */
export interface ModelProviderSeed {
    /** Its id in the public model index, which is both the integration slug and
     *  the prefix of every model slug the credential can serve. */
    slug: string;
    name: string;
    kind: ProviderKind;
    /** The variable the agent CLIs read the key from. */
    envVar: string;
    /** One line saying what is worth coming here for. */
    summary: string;
    docsUrl: string;
    /** Where the key is actually made. Absent where the page could not be
     *  reached to confirm it, and the documentation link is then the way in. */
    keyUrl?: string;
    /** An endpoint that refuses an unknown key, so one can be checked before it
     *  is stored. Absent where the provider's model list is public, since asking
     *  a public list about a key accepts anything. */
    probe?: string;
    /** What a repository runs on when this is the provider picked. */
    defaultModel: { label: string; slug: string };
    free?: FreeTier;
    /**
     * The exception to "the slug is its id in the public index": a provider the
     * index does not carry, which no agent runtime can resolve by name. It is
     * reached by its endpoint instead - `baseUrl` speaking `wire` - and the
     * runtimes are handed that endpoint the way they are handed the gateway's
     * (`opencode-model.ts`, `polar/models.ts`). Every operator-added provider is
     * one of these; a seeded one names its endpoint from the provider's docs.
     */
    outsideIndex?: boolean;
    /** The OpenAI- or Anthropic-compatible endpoint a chat is sent to. */
    baseUrl?: string;
    wire?: "openai" | "anthropic";
    /** Where an Anthropic-compatible client is pointed, when the provider serves
     *  one beside its OpenAI-compatible endpoint. */
    anthropicBaseUrl?: string;
    /** The header the key is sent in, for a provider that reads it from one of
     *  its own instead of `Authorization: Bearer` (`key-header.ts`). A record
     *  naming one needs `requires: 2`. */
    keyHeader?: "api-key" | "x-api-key";
    /** The key the shared logo lookup draws it by, when that is not its slug
     *  (`IntegrationLogo`). Absent draws by slug, and a monogram without one. */
    logo?: string;
    /** Where it is in its life (`provider-record.ts`). Absent is active. */
    status?: ProviderLifecycle;
    /** The provider catalog level needed to read this record
     *  (`PROVIDER_CATALOG_LEVEL`). Absent is 1. */
    requires?: number;
}

/**
 * The tail, grouped the way somebody scanning it thinks about it: the labs that
 * train their own models, the hosts that serve everybody's on their own
 * hardware, and the gateways that put one credential in front of several.
 */
// i18n-ignore (marked per line below): model names are the providers' own; the card's words come from `integrationWords`.
export const MODEL_PROVIDER_SEEDS: readonly ModelProviderSeed[] = [
    // -----------------------------------------------------------------------
    // Labs, which serve the models they train
    // -----------------------------------------------------------------------
    {
        slug: "mistral",
        name: "Mistral",
        kind: "lab",
        envVar: "MISTRAL_API_KEY",
        summary: "European models, with a coding model of their own.",
        docsUrl: "https://docs.mistral.ai/getting-started/models/",
        keyUrl: "https://console.mistral.ai/api-keys",
        probe: "https://api.mistral.ai/v1/models",
        defaultModel: { label: "Mistral Medium", slug: "mistral/mistral-medium-2508" }, // i18n-ignore
        free: {
            kind: "free",
            note: "An experiment tier that needs no card, rate limited rather than metered."
        }
    },
    {
        slug: "zai",
        name: "Z.AI",
        kind: "lab",
        envVar: "ZHIPU_API_KEY",
        summary: "The GLM models, and a coding plan priced for agents.",
        docsUrl: "https://docs.z.ai/guides/overview/pricing",
        keyUrl: "https://z.ai/manage-apikey/apikey-list",
        probe: "https://api.z.ai/api/paas/v4/models",
        defaultModel: { label: "GLM 5.3 (Z.AI)", slug: "zai/glm-5.3" } // i18n-ignore
    },
    {
        slug: "minimax",
        name: "MiniMax",
        kind: "lab",
        envVar: "MINIMAX_API_KEY",
        summary: "The M-series models, direct rather than through a router.",
        docsUrl: "https://platform.minimax.io/docs/guides/quickstart",
        keyUrl: "https://platform.minimax.io/user-center/basic-information/interface-key",
        probe: "https://api.minimax.io/anthropic/v1/models",
        defaultModel: { label: "MiniMax M3", slug: "minimax/MiniMax-M3" } // i18n-ignore
    },
    {
        slug: "cohere",
        name: "Cohere",
        kind: "lab",
        envVar: "COHERE_API_KEY",
        summary: "The Command models, built around retrieval and tool use.",
        docsUrl: "https://docs.cohere.com/docs/models",
        keyUrl: "https://dashboard.cohere.com/api-keys",
        probe: "https://api.cohere.com/v1/models",
        defaultModel: { label: "Command A (Cohere)", slug: "cohere/command-a-03-2025" }, // i18n-ignore
        free: {
            kind: "trial",
            note: "A trial key with a monthly call allowance, for evaluating rather than running on."
        }
    },
    {
        slug: "llama",
        name: "Meta Llama",
        kind: "lab",
        envVar: "LLAMA_API_KEY",
        summary: "The Meta Llama API has been retired. A key already stored is kept.",
        // Every page of llama.developer.meta.com now redirects here, and the
        // models listed there do not include it (read 2027-01-01). The preview
        // ended 2026-07-06.
        docsUrl: "https://dev.meta.ai/docs/models",
        // Deprecated rather than removed: nobody new is offered it, and what is
        // stored stays as it was.
        status: { state: "deprecated", since: "2026-07-06", reason: "shutdown" },
        defaultModel: { label: "Llama 4 Scout", slug: "llama/llama-4-scout-17b-16e-instruct-fp8" } // i18n-ignore
    },
    {
        slug: "alibaba",
        name: "Alibaba Model Studio",
        kind: "lab",
        envVar: "DASHSCOPE_API_KEY",
        summary: "The Qwen models, including the coder ones agents do well on.",
        docsUrl: "https://www.alibabacloud.com/help/en/model-studio/models",
        keyUrl: "https://bailian.console.alibabacloud.com/?tab=model#/api-key",
        probe: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models",
        defaultModel: { label: "Qwen3 Coder Plus", slug: "alibaba/qwen3-coder-plus" } // i18n-ignore
    },
    {
        slug: "venice",
        name: "Venice AI",
        kind: "lab",
        envVar: "VENICE_API_KEY",
        summary: "Serves other labs' models without keeping what is sent through it.",
        docsUrl: "https://docs.venice.ai",
        keyUrl: "https://venice.ai/settings/api",
        defaultModel: { label: "GLM 5.3 Flash (Venice)", slug: "venice/z-ai-glm-5-3-flash" } // i18n-ignore
    },
    {
        slug: "upstage",
        name: "Upstage",
        kind: "lab",
        envVar: "UPSTAGE_API_KEY",
        summary: "The Solar models, small enough to answer quickly.",
        docsUrl: "https://developers.upstage.ai/docs/apis/chat",
        keyUrl: "https://console.upstage.ai/api-keys",
        probe: "https://api.upstage.ai/v1/solar/models",
        defaultModel: { label: "Solar Pro 4", slug: "upstage/solar-pro4" } // i18n-ignore
    },
    {
        slug: "inception",
        name: "Inception",
        kind: "lab",
        envVar: "INCEPTION_API_KEY",
        summary: "A diffusion model that writes far faster than it reads.",
        docsUrl: "https://platform.inceptionlabs.ai/docs",
        defaultModel: { label: "Mercury 2 (Inception)", slug: "inception/mercury-2" }, // i18n-ignore
        free: { kind: "trial", note: "A block of tokens on signup, with no card." }
    },
    {
        slug: "arcee",
        name: "Arcee AI",
        kind: "lab",
        envVar: "ARCEE_API_KEY",
        summary: "Its own models beside the open ones, on one key.",
        docsUrl: "https://docs.arcee.ai",
        probe: "https://api.arcee.ai/api/v1/models",
        defaultModel: {
            label: "DeepSeek V4 Flash (Arcee)", // i18n-ignore
            slug: "arcee/deepseek/deepseek-v4-flash-latest"
        },
        free: { kind: "free", note: "A model kept free to use, with no card." }
    },
    {
        slug: "longcat",
        name: "LongCat",
        kind: "lab",
        envVar: "LONGCAT_API_KEY",
        summary: "One large model, offered without a bill attached.",
        docsUrl: "https://longcat.chat/platform/docs/",
        keyUrl: "https://longcat.chat/platform/api_keys",
        probe: "https://api.longcat.chat/openai/models",
        defaultModel: { label: "LongCat 2.0", slug: "longcat/LongCat-2.0" }, // i18n-ignore
        free: { kind: "free", note: "Free to call, within a rate limit." }
    },
    {
        slug: "sarvam",
        name: "Sarvam AI",
        kind: "lab",
        envVar: "SARVAM_API_KEY",
        summary: "Models trained for Indian languages.",
        docsUrl: "https://docs.sarvam.ai/api-reference-docs/getting-started/models",
        defaultModel: { label: "Sarvam 105B", slug: "sarvam/sarvam-105b" }, // i18n-ignore
        free: { kind: "trial", note: "Signup credits that do not expire." }
    },
    {
        slug: "stepfun-ai",
        name: "StepFun",
        kind: "lab",
        envVar: "STEPFUN_API_KEY",
        summary: "The Step models, on the endpoint served outside China.",
        docsUrl: "https://platform.stepfun.ai/docs/en/overview/concept",
        keyUrl: "https://platform.stepfun.ai/interface-key",
        probe: "https://api.stepfun.ai/v1/models",
        defaultModel: { label: "Step 3.7 Flash", slug: "stepfun-ai/step-3.7-flash" } // i18n-ignore
    },
    {
        slug: "xiaomi",
        name: "Xiaomi MiMo",
        kind: "lab",
        envVar: "XIAOMI_API_KEY",
        summary: "The MiMo models, with a very large window.",
        docsUrl: "https://platform.xiaomimimo.com/#/docs",
        keyUrl: "https://platform.xiaomimimo.com/#/apikey",
        probe: "https://api.xiaomimimo.com/v1/models",
        defaultModel: { label: "MiMo v2.5", slug: "xiaomi/mimo-v2.5" } // i18n-ignore
    },
    {
        slug: "volcengine",
        name: "Volcengine Ark",
        kind: "lab",
        envVar: "ARK_API_KEY",
        summary: "The Doubao models, and DeepSeek served beside them.",
        docsUrl: "https://www.volcengine.com/docs/82379/1330310",
        keyUrl: "https://console.volcengine.com/ark",
        probe: "https://ark.cn-beijing.volces.com/api/v3/models",
        defaultModel: {
            label: "Doubao Seed 2.0 Code", // i18n-ignore
            slug: "volcengine/doubao-seed-2-0-code-preview-260215"
        }
    },
    {
        slug: "modelscope",
        name: "ModelScope",
        kind: "lab",
        envVar: "MODELSCOPE_API_KEY",
        summary: "Alibaba's model hub, serving the Qwen family from it.",
        docsUrl: "https://modelscope.cn/docs/model-service/API-Inference/intro",
        keyUrl: "https://modelscope.cn/my/myaccesstoken",
        defaultModel: {
            label: "Qwen3 Coder 30B (ModelScope)", // i18n-ignore
            slug: "modelscope/Qwen/Qwen3-Coder-30B-A3B-Instruct"
        },
        free: { kind: "free", note: "A daily allowance on a hub account." }
    },

    // -----------------------------------------------------------------------
    // Hosts, which serve other people's models on their own hardware
    // -----------------------------------------------------------------------
    {
        slug: "togetherai",
        name: "Together AI",
        kind: "host",
        envVar: "TOGETHER_API_KEY",
        summary: "Most of the open models, on one key.",
        docsUrl: "https://docs.together.ai/docs/serverless-models",
        keyUrl: "https://api.together.ai/settings/api-keys",
        probe: "https://api.together.xyz/v1/models",
        defaultModel: { label: "Kimi K3 (Together)", slug: "togetherai/moonshotai/Kimi-K3" } // i18n-ignore
    },
    {
        slug: "fireworks-ai",
        name: "Fireworks AI",
        kind: "host",
        envVar: "FIREWORKS_API_KEY",
        summary: "Open models tuned for throughput rather than price.",
        docsUrl: "https://fireworks.ai/docs/",
        keyUrl: "https://app.fireworks.ai/settings/users/api-keys",
        probe: "https://api.fireworks.ai/inference/v1/models",
        defaultModel: {
            label: "Kimi K3 (Fireworks)", // i18n-ignore
            slug: "fireworks-ai/accounts/fireworks/models/kimi-k3"
        },
        free: { kind: "trial", note: "A starter credit on signup." }
    },
    {
        slug: "deepinfra",
        name: "DeepInfra",
        kind: "host",
        envVar: "DEEPINFRA_API_KEY",
        summary: "Open models at some of the lowest per-token prices.",
        docsUrl: "https://deepinfra.com/models",
        keyUrl: "https://deepinfra.com/dash/api_keys",
        defaultModel: { label: "Kimi K3 (DeepInfra)", slug: "deepinfra/moonshotai/Kimi-K3" }, // i18n-ignore
        free: { kind: "trial", note: "Signup credit, enough to try a run." }
    },
    {
        slug: "nebius",
        name: "Nebius Token Factory",
        kind: "host",
        envVar: "NEBIUS_API_KEY",
        summary: "European hardware, serving the open models.",
        docsUrl: "https://docs.tokenfactory.nebius.com/",
        keyUrl: "https://tokenfactory.nebius.com/",
        probe: "https://api.tokenfactory.nebius.com/v1/models",
        defaultModel: { label: "Kimi K3 (Nebius)", slug: "nebius/moonshotai/Kimi-K3" }, // i18n-ignore
        free: { kind: "trial", note: "Signup credit for evaluating." }
    },
    {
        slug: "huggingface",
        name: "Hugging Face",
        kind: "host",
        envVar: "HF_TOKEN",
        summary: "One token in front of every host the hub routes to.",
        docsUrl: "https://huggingface.co/docs/inference-providers",
        keyUrl: "https://huggingface.co/settings/tokens",
        defaultModel: {
            label: "DeepSeek V4 Flash (Hugging Face)", // i18n-ignore
            slug: "huggingface/deepseek-ai/DeepSeek-V4-Flash"
        },
        free: { kind: "free", note: "An allowance on a free account, with paid routing beyond it." }
    },
    {
        slug: "nvidia",
        name: "NVIDIA NIM",
        kind: "host",
        envVar: "NVIDIA_API_KEY",
        summary: "A wide catalog on NVIDIA's own endpoints.",
        docsUrl: "https://docs.api.nvidia.com/nim/",
        keyUrl: "https://build.nvidia.com/settings/api-keys",
        defaultModel: { label: "Kimi K3 (NVIDIA)", slug: "nvidia/moonshotai/kimi-k3" }, // i18n-ignore
        free: { kind: "free", note: "A developer allowance, rate limited rather than billed." }
    },
    {
        slug: "baseten",
        name: "Baseten",
        kind: "host",
        envVar: "BASETEN_API_KEY",
        summary: "Dedicated deployments as well as the shared endpoints.",
        docsUrl: "https://docs.baseten.co/inference/model-apis/overview",
        keyUrl: "https://app.baseten.co/settings/api_keys",
        probe: "https://inference.baseten.co/v1/models",
        defaultModel: { label: "Kimi K3 (Baseten)", slug: "baseten/moonshotai/Kimi-K3" }, // i18n-ignore
        free: { kind: "trial", note: "Trial credits on signup." }
    },
    {
        slug: "ollama-cloud",
        name: "Ollama Cloud",
        kind: "host",
        envVar: "OLLAMA_API_KEY",
        summary: "The models you would run locally, run somewhere with the memory.",
        docsUrl: "https://docs.ollama.com/cloud",
        keyUrl: "https://ollama.com/settings/keys",
        defaultModel: { label: "Kimi K3 (Ollama Cloud)", slug: "ollama-cloud/kimi-k3" }, // i18n-ignore
        free: { kind: "free", note: "An hourly and daily allowance on a free account." }
    },
    {
        slug: "siliconflow",
        name: "SiliconFlow",
        kind: "host",
        envVar: "SILICONFLOW_API_KEY",
        summary: "A broad Chinese-model catalog on one key.",
        docsUrl: "https://cloud.siliconflow.com/models",
        keyUrl: "https://cloud.siliconflow.com/account/ak",
        probe: "https://api.siliconflow.com/v1/models",
        defaultModel: { label: "GLM 5.2 (SiliconFlow)", slug: "siliconflow/zai-org/GLM-5.2" }, // i18n-ignore
        free: { kind: "free", note: "Some models served at no cost, the rest metered." }
    },
    {
        slug: "novita-ai",
        name: "Novita AI",
        kind: "host",
        envVar: "NOVITA_API_KEY",
        summary: "Open models with GPU rental beside them.",
        docsUrl: "https://novita.ai/docs/guides/introduction",
        keyUrl: "https://novita.ai/settings/key-management",
        defaultModel: { label: "Kimi K3 (Novita)", slug: "novita-ai/moonshotai/kimi-k3" }, // i18n-ignore
        free: { kind: "trial", note: "A small credit on signup." }
    },
    {
        slug: "chutes",
        name: "Chutes",
        kind: "host",
        envVar: "CHUTES_API_KEY",
        summary: "Open models served inside attested hardware.",
        docsUrl: "https://llm.chutes.ai/v1/models",
        keyUrl: "https://chutes.ai/app/api",
        defaultModel: { label: "Kimi K3 (Chutes)", slug: "chutes/moonshotai/Kimi-K3-TEE" } // i18n-ignore
    },
    {
        slug: "scaleway",
        name: "Scaleway",
        kind: "host",
        envVar: "SCALEWAY_API_KEY",
        summary: "Open models on French hardware, under EU rules.",
        docsUrl: "https://www.scaleway.com/en/docs/generative-apis/",
        keyUrl: "https://console.scaleway.com/iam/api-keys",
        probe: "https://api.scaleway.ai/v1/models",
        defaultModel: {
            label: "Qwen3 235B (Scaleway)", // i18n-ignore
            slug: "scaleway/qwen3-235b-a22b-instruct-2507"
        },
        free: { kind: "trial", note: "A block of tokens for new accounts." }
    },
    {
        slug: "ovhcloud",
        name: "OVHcloud AI Endpoints",
        kind: "host",
        envVar: "OVHCLOUD_API_KEY",
        summary: "Open models on European hardware.",
        docsUrl: "https://www.ovhcloud.com/en/public-cloud/ai-endpoints/catalog/",
        keyUrl: "https://endpoints.ai.cloud.ovh.net/",
        defaultModel: {
            label: "Qwen3 Coder 30B (OVHcloud)", // i18n-ignore
            slug: "ovhcloud/qwen3-coder-30b-a3b-instruct"
        }
    },
    {
        slug: "wandb",
        name: "Weights & Biases",
        kind: "host",
        envVar: "WANDB_API_KEY",
        summary: "Inference beside the run tracking, on the same key.",
        docsUrl: "https://docs.wandb.ai/guides/integrations/inference/",
        keyUrl: "https://wandb.ai/authorize",
        probe: "https://api.inference.wandb.ai/v1/models",
        defaultModel: { label: "GLM 5.2 (W&B)", slug: "wandb/zai-org/GLM-5.2" } // i18n-ignore
    },
    {
        slug: "friendli",
        name: "FriendliAI",
        kind: "host",
        envVar: "FRIENDLI_TOKEN",
        summary: "Serverless endpoints for the open models.",
        docsUrl: "https://friendli.ai/docs/guides/serverless_endpoints/introduction",
        keyUrl: "https://suite.friendli.ai/",
        defaultModel: { label: "GLM 5.3 (Friendli)", slug: "friendli/zai-org/GLM-5.3" }, // i18n-ignore
        free: { kind: "free", note: "A free tier on the serverless endpoints, with no card." }
    },
    {
        slug: "hetzner",
        name: "Hetzner",
        kind: "host",
        envVar: "HETZNER_API_KEY",
        summary: "Open models on German hardware, from the hosting company.",
        docsUrl: "https://experiments.hetzner.com/docs/inference",
        keyUrl: "https://console.hetzner.com/",
        probe: "https://inference.hetzner.com/api/v1/models",
        defaultModel: { label: "Qwen3.8 27B (Hetzner)", slug: "hetzner/Qwen3.8-27B" }, // i18n-ignore
        free: { kind: "free", note: "Served at no per-token cost while it is an experiment." }
    },
    {
        slug: "tinfoil",
        name: "Tinfoil",
        kind: "host",
        envVar: "TINFOIL_API_KEY",
        summary: "Runs inside enclaves, so the host cannot read the prompt.",
        docsUrl: "https://docs.tinfoil.sh",
        keyUrl: "https://tinfoil.sh/dashboard",
        defaultModel: { label: "DeepSeek V4 Flash (Tinfoil)", slug: "tinfoil/deepseek-v4-flash" } // i18n-ignore
    },
    {
        slug: "vultr",
        name: "Vultr",
        kind: "host",
        envVar: "VULTR_API_KEY",
        summary: "Serverless inference beside the rest of the cloud account.",
        docsUrl: "https://api.vultrinference.com/",
        defaultModel: { label: "MiMo v2.5 Pro (Vultr)", slug: "vultr/XiaomiMiMo/MiMo-V2.5-Pro" } // i18n-ignore
    },
    {
        slug: "crusoe",
        name: "Crusoe",
        kind: "host",
        envVar: "CRUSOE_API_KEY",
        summary: "Open models on hardware run off stranded energy.",
        docsUrl: "https://docs.crusoecloud.com/managed-inference/overview",
        keyUrl: "https://console.crusoecloud.com/",
        probe: "https://api.inference.crusoecloud.com/v1/models",
        defaultModel: { label: "GLM 5.2 (Crusoe)", slug: "crusoe/zai/GLM-5.2" } // i18n-ignore
    },
    {
        slug: "gmicloud",
        name: "GMI Cloud",
        kind: "host",
        envVar: "GMICLOUD_API_KEY",
        summary: "Open models with dedicated capacity behind them.",
        docsUrl: "https://docs.gmicloud.ai/inference-engine/api-reference/llm-api-reference",
        probe: "https://api.gmi-serving.com/v1/models",
        defaultModel: {
            label: "DeepSeek V4 Pro (GMI)", // i18n-ignore
            slug: "gmicloud/deepseek-ai/DeepSeek-V4-Pro"
        }
    },
    {
        slug: "io-net",
        name: "IO.NET",
        kind: "host",
        envVar: "IOINTELLIGENCE_API_KEY",
        summary: "Open models on a distributed GPU network.",
        docsUrl: "https://io.net/docs/guides/intelligence/io-intelligence",
        keyUrl: "https://ai.io.net/ai/api-keys",
        defaultModel: {
            label: "Qwen3 235B (IO.NET)", // i18n-ignore
            slug: "io-net/Qwen/Qwen3-235B-A22B-Thinking-2507"
        },
        free: { kind: "free", note: "A daily allowance on a free account." }
    },
    {
        slug: "berget",
        name: "Berget.AI",
        kind: "host",
        envVar: "BERGET_API_KEY",
        summary: "Open models on Swedish hardware, under EU rules.",
        docsUrl: "https://api.berget.ai",
        keyUrl: "https://console.berget.ai/",
        defaultModel: { label: "GLM 5.2 (Berget)", slug: "berget/zai-org/GLM-5.2" } // i18n-ignore
    },

    // -----------------------------------------------------------------------
    // Gateways, which put one credential in front of several providers
    // -----------------------------------------------------------------------
    {
        slug: "vercel",
        name: "Vercel AI Gateway",
        kind: "gateway",
        envVar: "AI_GATEWAY_API_KEY",
        summary: "One key for the frontier models, billed through Vercel.",
        docsUrl: "https://vercel.com/docs/ai-gateway",
        keyUrl: "https://vercel.com/docs/ai-gateway",
        defaultModel: { label: "Grok 4.20 (Vercel)", slug: "vercel/spacexai/grok-4.20-reasoning" }, // i18n-ignore
        free: { kind: "trial", note: "A starting credit on a Vercel account." }
    },
    {
        slug: "requesty",
        name: "Requesty",
        kind: "gateway",
        envVar: "REQUESTY_API_KEY",
        summary: "Routing across several hundred models, with spend caps.",
        docsUrl: "https://requesty.ai/solution/llm-routing/models",
        defaultModel: { label: "GPT 5.5 Pro (Requesty)", slug: "requesty/gpt-5.5-pro" }, // i18n-ignore
        free: { kind: "free", note: "A daily request allowance before anything is billed." }
    },
    {
        slug: "zenmux",
        name: "ZenMux",
        kind: "gateway",
        envVar: "ZENMUX_API_KEY",
        summary: "One key across the frontier labs.",
        docsUrl: "https://docs.zenmux.ai",
        keyUrl: "https://zenmux.ai/settings/keys",
        defaultModel: { label: "Grok 4.2 Fast (ZenMux)", slug: "zenmux/x-ai/grok-4.2-fast" } // i18n-ignore
    },
    {
        slug: "nano-gpt",
        name: "NanoGPT",
        kind: "gateway",
        envVar: "NANO_GPT_API_KEY",
        summary: "The widest catalog of the routers, paid per request.",
        docsUrl: "https://docs.nano-gpt.com",
        keyUrl: "https://nano-gpt.com/api",
        defaultModel: { label: "GPT 5.6 Sol (NanoGPT)", slug: "nano-gpt/openai/gpt-5.6-sol" } // i18n-ignore
    },
    {
        slug: "kilo",
        name: "Kilo Gateway",
        kind: "gateway",
        envVar: "KILO_API_KEY",
        summary: "The router behind the Kilo coding tools.",
        docsUrl: "https://kilo.ai",
        keyUrl: "https://app.kilocode.ai/",
        defaultModel: { label: "Grok 4.20 (Kilo)", slug: "kilo/x-ai/grok-4.20" } // i18n-ignore
    },
    {
        slug: "llmgateway",
        name: "LLM Gateway",
        kind: "gateway",
        envVar: "LLMGATEWAY_API_KEY",
        summary: "An open-source router you can also host yourself.",
        docsUrl: "https://llmgateway.io/docs",
        keyUrl: "https://llmgateway.io/dashboard",
        defaultModel: {
            label: "Grok 4.1 Fast (LLM Gateway)", // i18n-ignore
            slug: "llmgateway/grok-4-1-fast-reasoning"
        },
        free: { kind: "free", note: "A free tier on the hosted router." }
    },
    {
        slug: "poe",
        name: "Poe",
        kind: "gateway",
        envVar: "POE_API_KEY",
        summary: "Spends the points a Poe subscription already includes.",
        docsUrl: "https://creator.poe.com/docs/external-applications/openai-compatible-api",
        defaultModel: { label: "Grok 4 Fast (Poe)", slug: "poe/xai/grok-4-fast-reasoning" } // i18n-ignore
    },
    // -----------------------------------------------------------------------
    // Cloud accounts: more than a key, added from the cloud accounts card
    // (`agents/cloud-credentials.ts`) rather than pasted
    // -----------------------------------------------------------------------
    {
        slug: "amazon-bedrock",
        name: "Amazon Bedrock",
        kind: "host",
        envVar: "AWS_BEARER_TOKEN_BEDROCK",
        summary: "The labs' models on an AWS account, billed by AWS.",
        docsUrl: "https://docs.aws.amazon.com/bedrock/latest/userguide/models-supported.html",
        defaultModel: {
            label: "Claude Sonnet 4.6 (Bedrock)", // i18n-ignore
            slug: "amazon-bedrock/eu.anthropic.claude-sonnet-4-6"
        }
    },
    {
        slug: "azure",
        name: "Azure OpenAI",
        kind: "host",
        envVar: "AZURE_API_KEY",
        summary: "OpenAI's models deployed in your own Azure resource.",
        docsUrl: "https://learn.microsoft.com/en-us/azure/ai-services/openai/concepts/models",
        defaultModel: { label: "GPT-5.4 (Azure)", slug: "azure/gpt-5.4" } // i18n-ignore
    },
    {
        slug: "google-vertex",
        name: "Google Vertex AI",
        kind: "host",
        envVar: "GOOGLE_VERTEX_API_KEY",
        summary: "Gemini on a Google Cloud project, billed by Google Cloud.",
        docsUrl: "https://cloud.google.com/vertex-ai/generative-ai/docs/models",
        defaultModel: {
            label: "Gemini 3.1 Pro (Vertex)", // i18n-ignore
            slug: "google-vertex/gemini-3.1-pro-preview"
        }
    },
    {
        slug: "snowflake-cortex",
        name: "Snowflake Cortex",
        kind: "host",
        envVar: "SNOWFLAKE_CORTEX_PAT",
        summary: "Models that run inside your Snowflake account.",
        docsUrl: "https://docs.snowflake.com/en/user-guide/snowflake-cortex/cortex-rest-api",
        defaultModel: {
            label: "Claude Sonnet 4.6 (Snowflake)", // i18n-ignore
            slug: "snowflake-cortex/claude-sonnet-4-6"
        }
    },
    {
        slug: "digitalocean",
        name: "DigitalOcean",
        kind: "host",
        envVar: "DIGITALOCEAN_ACCESS_TOKEN",
        summary: "Serverless inference on a DigitalOcean account.",
        docsUrl: "https://docs.digitalocean.com/products/gradient-ai-platform/details/models/",
        defaultModel: {
            label: "Claude 4.5 Sonnet (DigitalOcean)", // i18n-ignore
            slug: "digitalocean/anthropic-claude-4.5-sonnet"
        }
    },
    {
        slug: "perplexity-agent",
        name: "Perplexity",
        kind: "gateway",
        envVar: "PERPLEXITY_API_KEY",
        summary: "Its own search models and other labs', on one key.",
        docsUrl: "https://docs.perplexity.ai/docs/agent-api/models",
        defaultModel: { label: "Sonar (Perplexity)", slug: "perplexity-agent/perplexity/sonar" } // i18n-ignore
    },
    {
        slug: "databricks",
        name: "Databricks",
        kind: "host",
        envVar: "DATABRICKS_TOKEN",
        summary: "The labs' models on your own Databricks workspace.",
        docsUrl: "https://docs.databricks.com/aws/en/machine-learning/foundation-models/",
        defaultModel: {
            label: "Claude Opus 5.6 (Databricks)", // i18n-ignore
            slug: "databricks/system.ai.claude-opus-5-6"
        }
    },
    {
        slug: "watsonx",
        name: "IBM watsonx.ai",
        kind: "host",
        envVar: "WATSONX_AI_APIKEY",
        summary: "Granite and open models on IBM Cloud, billed to your project.",
        docsUrl: "https://www.ibm.com/docs/en/watsonx/saas?topic=solutions-supported-foundation-models",
        defaultModel: { label: "GPT OSS 120B (watsonx.ai)", slug: "watsonx/openai/gpt-oss-120b" } // i18n-ignore
    },
    {
        slug: "cloudflare-ai-gateway",
        name: "Cloudflare AI Gateway",
        kind: "gateway",
        envVar: "CLOUDFLARE_API_TOKEN",
        summary: "Every lab's models on your Cloudflare account, with its logs and limits.",
        docsUrl: "https://developers.cloudflare.com/ai-gateway/",
        defaultModel: {
            label: "Claude Sonnet 5.6 (Cloudflare)", // i18n-ignore
            slug: "cloudflare-ai-gateway/anthropic/claude-sonnet-5.6"
        }
    },
    {
        slug: "sap-ai-core",
        name: "SAP AI Core",
        kind: "gateway",
        envVar: "AICORE_SERVICE_KEY",
        summary: "The labs' models through your company's SAP AI Core.",
        docsUrl: "https://help.sap.com/docs/sap-ai-core",
        defaultModel: {
            label: "Claude 4.8 Opus (SAP AI Core)", // i18n-ignore
            slug: "sap-ai-core/anthropic--claude-4.8-opus"
        }
    },
    {
        slug: "neon",
        name: "Neon AI Gateway",
        kind: "gateway",
        envVar: "NEON_AI_GATEWAY_TOKEN",
        summary: "One credential from your Neon project for several labs' models.",
        docsUrl: "https://neon.com/docs/ai-gateway/overview",
        defaultModel: { label: "Claude Sonnet 5.5 (Neon)", slug: "neon/claude-sonnet-5-5" } // i18n-ignore
    },
    {
        slug: "infomaniak",
        name: "Infomaniak",
        kind: "host",
        envVar: "INFOMANIAK_API_KEY",
        summary: "Open models hosted in Switzerland.",
        docsUrl: "https://www.infomaniak.com/en/hosting/ai-services/open-source-models",
        defaultModel: { label: "Kimi K2.6 (Infomaniak)", slug: "infomaniak/moonshotai/Kimi-K2.6" } // i18n-ignore
    },
    {
        slug: "helicone",
        name: "Helicone",
        kind: "gateway",
        envVar: "HELICONE_API_KEY",
        summary: "Routes and records the calls, for looking at afterwards.",
        docsUrl: "https://helicone.ai/models",
        keyUrl: "https://us.helicone.ai/developer",
        defaultModel: { label: "Grok 4 Fast (Helicone)", slug: "helicone/grok-4-fast-reasoning" } // i18n-ignore
    },
    {
        slug: "fastrouter",
        name: "FastRouter",
        kind: "gateway",
        envVar: "FASTROUTER_API_KEY",
        summary: "Picks the cheapest host serving the model asked for.",
        docsUrl: "https://fastrouter.ai/models",
        defaultModel: { label: "GPT 5.5 Pro (FastRouter)", slug: "fastrouter/openai/gpt-5.5-pro" }, // i18n-ignore
        free: { kind: "free", note: "A free tier before anything is billed." }
    },
    {
        slug: "anyapi",
        name: "AnyAPI",
        kind: "gateway",
        envVar: "ANYAPI_API_KEY",
        summary: "One key across the frontier models, paid as you go.",
        docsUrl: "https://docs.anyapi.ai",
        probe: "https://api.anyapi.ai/v1/models",
        defaultModel: { label: "GPT 5.4 (AnyAPI)", slug: "anyapi/openai/gpt-5.4" }, // i18n-ignore
        free: { kind: "free", note: "A free tier for trying it." }
    },
    {
        slug: "unorouter",
        name: "UnoRouter",
        kind: "gateway",
        envVar: "UNOROUTER_API_KEY",
        summary: "Serves some of its catalog at no cost.",
        docsUrl: "https://unorouter.com/models",
        keyUrl: "https://unorouter.com/dashboard",
        defaultModel: { label: "GPT 5.5 (UnoRouter)", slug: "unorouter/gpt-5.5" }, // i18n-ignore
        free: { kind: "free", note: "Models marked free are served at no per-token cost." }
    },
    {
        slug: "orcarouter",
        name: "OrcaRouter",
        kind: "gateway",
        envVar: "ORCAROUTER_API_KEY",
        summary: "One key across the frontier labs.",
        docsUrl: "https://docs.orcarouter.ai",
        keyUrl: "https://www.orcarouter.ai/",
        defaultModel: { label: "GPT 5.5 Pro (OrcaRouter)", slug: "orcarouter/openai/gpt-5.5-pro" } // i18n-ignore
    },
    {
        slug: "synthetic",
        name: "Synthetic",
        kind: "gateway",
        envVar: "SYNTHETIC_API_KEY",
        summary: "A flat monthly price rather than a per-token one.",
        docsUrl: "https://synthetic.new/pricing",
        defaultModel: { label: "Kimi K3 (Synthetic)", slug: "synthetic/hf:moonshotai/Kimi-K3" } // i18n-ignore
    },
    {
        slug: "opencode",
        name: "OpenCode Zen",
        kind: "gateway",
        envVar: "OPENCODE_API_KEY",
        summary: "The models the agent runtime itself is built around.",
        docsUrl: "https://opencode.ai/docs/zen",
        keyUrl: "https://opencode.ai/auth",
        defaultModel: { label: "GPT 5.5 Pro (Zen)", slug: "opencode/gpt-5.5-pro" } // i18n-ignore
    },
    {
        // The flat-rate plan beside Zen, from the same console. models.dev gives
        // both `OPENCODE_API_KEY`, but two providers on one variable means the
        // second key overwrites the first, so Go's is named here. Nothing reads
        // it by that name: OpenCode takes the chosen key from its own config
        // (`opencode-model.ts`), and Polar calls the endpoint directly.
        slug: "opencode-go",
        name: "OpenCode Go",
        kind: "gateway",
        envVar: "OPENCODE_GO_API_KEY",
        summary: "A flat monthly plan for the open coding models.",
        docsUrl: "https://opencode.ai/docs/go",
        keyUrl: "https://opencode.ai/auth",
        defaultModel: { label: "Kimi K3 (Go)", slug: "opencode-go/kimi-k3" } // i18n-ignore
    },
    {
        // Signed in from AI provider keys (`provider-logins.ts`), never pasted:
        // the stored secret is the login, and Polar unwraps its token. The
        // index names GITHUB_TOKEN, which is the sessions' git credential, so
        // the Copilot CLI's own first-choice variable is used instead (GitHub's
        // Copilot CLI docs, "Authenticating with a personal access token").
        slug: "github-copilot",
        name: "GitHub Copilot",
        kind: "gateway",
        envVar: "COPILOT_GITHUB_TOKEN",
        summary: "Chats on the models a Copilot plan already includes.",
        docsUrl: "https://docs.github.com/en/copilot",
        defaultModel: { label: "GPT-5 mini (Copilot)", slug: "github-copilot/gpt-5-mini" } // i18n-ignore
    },
    {
        // Signed in like Copilot. The index names GITLAB_TOKEN, the sessions'
        // git credential, so this login gets a name of its own that nothing
        // else reads; Polar calls GitLab's AI gateway itself (`login-models.ts`).
        slug: "gitlab",
        name: "GitLab Duo",
        kind: "gateway",
        envVar: "GITLAB_DUO_TOKEN",
        summary: "Chats on the models a GitLab Duo seat already includes.",
        docsUrl: "https://docs.gitlab.com/user/gitlab_duo/",
        defaultModel: { label: "Claude Sonnet 4.5 (Duo)", slug: "gitlab/duo-chat-sonnet-4-5" } // i18n-ignore
    },
    {
        slug: "cortecs",
        name: "Cortecs",
        kind: "gateway",
        envVar: "CORTECS_API_KEY",
        summary: "Routing with EU hosting where the model allows it.",
        docsUrl: "https://api.cortecs.ai/v1/models",
        keyUrl: "https://cortecs.ai/",
        defaultModel: { label: "GPT 5.6 Sol (Cortecs)", slug: "cortecs/gpt-5.6-sol" } // i18n-ignore
    },
    {
        slug: "edenai",
        name: "Eden AI",
        kind: "gateway",
        envVar: "EDENAI_API_KEY",
        summary: "One key across the labs and the clouds serving them.",
        docsUrl: "https://docs.edenai.co",
        keyUrl: "https://app.edenai.run/admin/account/settings",
        defaultModel: { label: "GPT 5.5 Pro (Eden AI)", slug: "edenai/openai/gpt-5.5-pro" } // i18n-ignore
    },
    {
        slug: "cline-pass",
        name: "ClinePass",
        kind: "gateway",
        envVar: "CLINE_API_KEY",
        summary: "Spends a ClinePass subscription instead of a provider bill.",
        docsUrl: "https://docs.cline.bot/getting-started/clinepass",
        keyUrl: "https://app.cline.bot/",
        defaultModel: { label: "Kimi K3 (ClinePass)", slug: "cline-pass/cline-pass/kimi-k3" } // i18n-ignore
    },
    {
        // Not in the public index, so this is the documented exception: reached
        // by its endpoint rather than by name. Every fact below is from its own
        // docs (https://coarena.ai/docs); its model list answers without a key,
        // which is why the check asks /limits instead.
        slug: "coarena",
        name: "Coarena",
        kind: "gateway",
        envVar: "COARENA_API_KEY",
        summary: "Frontier models behind one key, some of them free every day.",
        docsUrl: "https://coarena.ai/docs",
        keyUrl: "https://coarena.ai/account/api",
        probe: "https://coarena.ai/api/v1/limits",
        outsideIndex: true,
        baseUrl: "https://coarena.ai/api/v1",
        wire: "openai",
        anthropicBaseUrl: "https://coarena.ai/api",
        defaultModel: { label: "Claude Sonnet 5.5 (Coarena)", slug: "coarena/claude-sonnet-5-5" }, // i18n-ignore
        free: { kind: "free", note: "Some models are free every day, with no card needed." }
    },
    {
        // Not in the public index either. Every fact below is from its own docs
        // (https://numes.ai/docs/api-reference/overview): an OpenAI-compatible
        // API at /api/v1, a Bearer key, and a model list that answers 401
        // without one - so it is the key check, and the list is read with the
        // key once it is saved (`endpoint-models.ts`). The default is the model
        // its own quickstart sends. Prepaid only, so no free tier.
        slug: "numes",
        name: "Numes",
        kind: "gateway",
        envVar: "NUMES_API_KEY",
        summary: "A marketplace of independent hosts behind one key, paid in USD or Bitcoin.",
        docsUrl: "https://numes.ai/docs/quickstart",
        probe: "https://api.numes.ai/api/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.numes.ai/api/v1",
        wire: "openai",
        defaultModel: { label: "GPT 6 Luna (Numes)", slug: "numes/openai/gpt-6-luna" } // i18n-ignore
    },
    {
        // Not in the public index. Every fact below is from its own site and
        // docs (https://oneaiapikey.com/docs/api-reference, read 2026-12-07): an
        // OpenAI-compatible API at /v1 and an Anthropic-compatible one at the
        // root, a Bearer key, and a model list that answers 401 without one
        // (observed), so that list is the key check. The default is the model
        // its API reference sends. No free-tier badge: the site advertises free
        // models, but the same reference says API keys need its paid Verified
        // Go plan, and a badge that may be false is worse than none.
        slug: "oneaiapikey",
        name: "One AI API Key",
        kind: "gateway",
        envVar: "ONEAIAPIKEY_API_KEY",
        summary: "Many models behind one key, with OpenAI- and Anthropic-compatible APIs.",
        docsUrl: "https://oneaiapikey.com/docs/api-reference",
        keyUrl: "https://oneaiapikey.com/console/keys",
        probe: "https://api.oneaiapikey.com/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.oneaiapikey.com/v1",
        wire: "openai",
        anthropicBaseUrl: "https://api.oneaiapikey.com",
        defaultModel: {
            label: "GPT 6 Luna free (One AI API Key)", // i18n-ignore
            slug: "oneaiapikey/gpt-6-luna:free"
        }
    },
    {
        // Not in the public index. Every fact below is from its own docs
        // (https://docs.experientiallabs.ai/docs, read 2026-12-13): an
        // OpenAI-compatible API at /v1 and an Anthropic-compatible one at the
        // bare origin, a Bearer `xpl_` key created on its Access page, and a
        // model list that answers 401 without one (observed), so that list is
        // the key check. The default is the model its quickstart sends; free
        // daily models need a verified card there.
        slug: "experiential",
        name: "Experiential",
        kind: "gateway",
        envVar: "EXPLABS_API_KEY",
        summary: "Every model behind one key, at provider price, with routing and failover.",
        docsUrl: "https://docs.experientiallabs.ai/docs/quickstart",
        keyUrl: "https://platform.experientiallabs.ai/access",
        probe: "https://api.experientiallabs.ai/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.experientiallabs.ai/v1",
        wire: "openai",
        anthropicBaseUrl: "https://api.experientiallabs.ai",
        defaultModel: { label: "GPT 6 Luna (Experiential)", slug: "experiential/gpt-6-luna" }, // i18n-ignore
        free: { kind: "free", note: "Some models are free every day once a card is verified." }
    },
    {
        // Not in the public index. Every fact below is from its own guide
        // (https://cantrustai.xyz/llms.txt, read 2026-12-14) and was observed:
        // an OpenAI-compatible chat API at /v1 with a Bearer key from its site,
        // billed in prepaid compute tokens, so no free tier. It serves no
        // /v1/models (404), so there is no probe and no model list beyond the
        // default; a key is proven by its first call.
        slug: "cantrustai",
        name: "CanTrustAI",
        kind: "gateway",
        envVar: "CANTRUST_KEY",
        summary: "Frontier models behind one key, paid with prepaid compute tokens.",
        docsUrl: "https://cantrustai.xyz/docs",
        keyUrl: "https://cantrustai.xyz",
        outsideIndex: true,
        baseUrl: "https://api.cantrustai.xyz/v1",
        wire: "openai",
        defaultModel: {
            label: "Claude Sonnet 5.5 (CanTrustAI)", // i18n-ignore
            slug: "cantrustai/anthropic/claude-sonnet-5.5"
        }
    },
    // -----------------------------------------------------------------------
    // Free-tier providers the public index does not carry. Each endpoint is
    // the one the provider documents (read 2026-11-30), every one of them
    // OpenAI-compatible with a Bearer key. A
    // probe is only written where the endpoint is documented to refuse an
    // unknown key; the rest are proven by their first call.
    // -----------------------------------------------------------------------
    {
        // Anonymous access works for its basic models, so
        // it is one of the keyless providers an administrator can switch on
        // (`polar/keyless.ts`); a token only raises the hourly allowance.
        slug: "llm7",
        name: "LLM7",
        kind: "gateway",
        envVar: "LLM7_API_KEY",
        summary: "A handful of open models behind one endpoint, usable without a key.",
        docsUrl: "https://llm7.io",
        outsideIndex: true,
        baseUrl: "https://api.llm7.io/v1",
        wire: "openai",
        defaultModel: { label: "GPT OSS 20B (LLM7)", slug: "llm7/gpt-oss-20b" }, // i18n-ignore
        free: { kind: "free", note: "Anonymous calls are allowed, rate limited per address." }
    },
    {
        // A volunteer cluster behind an OpenAI-compatible proxy; the documented
        // anonymous key is ten zeros, at the lowest queue priority.
        slug: "aihorde",
        name: "AI Horde",
        kind: "host",
        envVar: "AI_HORDE_API_KEY",
        summary: "Community-run workers serving open models, free with an anonymous key.",
        docsUrl: "https://aihorde.net",
        keyUrl: "https://aihorde.net/register",
        outsideIndex: true,
        baseUrl: "https://oai.aihorde.net/v1",
        wire: "openai",
        defaultModel: { label: "Horde default", slug: "aihorde/koboldcpp/default" }, // i18n-ignore
        free: {
            kind: "free",
            note: "Free and anonymous, answered by whichever volunteer worker is free."
        }
    },
    {
        // Every fact below is from its own docs (https://free.ai/api/, read
        // 2026-12-13) and was observed: an OpenAI-compatible API at /v1 with a
        // Bearer key, whose chat endpoint also answers with no key at all from
        // an anonymous free pool - so an unknown key is not refused and there
        // is no probe. Its model list is public and answers
        // `{ models: [...] }` rather than `{ data: [...] }` (`endpoint-models.ts`).
        // The default is its self-hosted free model.
        slug: "free-ai",
        name: "Free.ai",
        kind: "gateway",
        envVar: "FREE_AI_API_KEY",
        summary: "Hundreds of models behind one endpoint, usable without a key.",
        docsUrl: "https://free.ai/api/",
        outsideIndex: true,
        baseUrl: "https://api.free.ai/v1",
        wire: "openai",
        defaultModel: { label: "Qwen4 35B (Free.ai)", slug: "free-ai/qwen7b" }, // i18n-ignore
        free: {
            kind: "free",
            note: "Anonymous calls are allowed; a confirmed account adds a daily allowance."
        }
    },
    {
        // The unified endpoint publishable keys use now; its model list is
        // public, so the check asks the authenticated key endpoint instead.
        slug: "pollinations",
        name: "Pollinations",
        kind: "gateway",
        envVar: "POLLINATIONS_API_KEY",
        summary: "Shared free capacity across open models, with a publishable key.",
        docsUrl: "https://pollinations.ai",
        keyUrl: "https://enter.pollinations.ai",
        probe: "https://gen.pollinations.ai/account/key",
        outsideIndex: true,
        baseUrl: "https://gen.pollinations.ai/v1",
        wire: "openai",
        defaultModel: { label: "OpenAI (Pollinations)", slug: "pollinations/openai" }, // i18n-ignore
        free: { kind: "free", note: "Free capacity accrues over time for each key." }
    },
    {
        // The key is "account_id:token": the account goes in the address and
        // the token is the Bearer (`provider-endpoints.ts` endpointForKey). The
        // token is checked at Cloudflare's own verify endpoint.
        slug: "cloudflare-workers-ai",
        name: "Cloudflare Workers AI",
        kind: "host",
        envVar: "CLOUDFLARE_WORKERS_AI_KEY",
        summary: "Open models on Cloudflare's network, with a daily free allowance.",
        docsUrl:
            "https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/",
        keyUrl: "https://dash.cloudflare.com/profile/api-tokens",
        probe: "https://api.cloudflare.com/client/v4/user/tokens/verify",
        defaultModel: {
            label: "Llama 3.3 70B (Workers AI)", // i18n-ignore
            slug: "cloudflare-workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast"
        },
        free: { kind: "free", note: "A daily allowance of free neurons on every account." }
    },
    {
        slug: "routeway",
        name: "Routeway",
        kind: "gateway",
        envVar: "ROUTEWAY_API_KEY",
        summary: "An aggregator with free models on a key that needs no card.",
        docsUrl: "https://routeway.ai",
        outsideIndex: true,
        baseUrl: "https://api.routeway.ai/v1",
        wire: "openai",
        defaultModel: { label: "Routeway default", slug: "routeway/deepseek-v3.1:free" }, // i18n-ignore
        free: { kind: "free", note: "Free models on a key made without a card." }
    },
    {
        slug: "navy",
        name: "NavyAI",
        kind: "gateway",
        envVar: "NAVY_API_KEY",
        summary: "One unified API in front of several labs' models.",
        docsUrl: "https://api.navy",
        outsideIndex: true,
        baseUrl: "https://api.navy/v1",
        wire: "openai",
        defaultModel: { label: "GPT 4.1 Mini (NavyAI)", slug: "navy/gpt-4.1-mini" } // i18n-ignore
    },
    {
        slug: "sealion",
        name: "SEA-LION",
        kind: "lab",
        envVar: "SEALION_API_KEY",
        summary: "AI Singapore's models for Southeast Asian languages.",
        docsUrl: "https://docs.sea-lion.ai",
        keyUrl: "https://playground.sea-lion.ai",
        outsideIndex: true,
        baseUrl: "https://api.sea-lion.ai/v1",
        wire: "openai",
        defaultModel: {
            label: "Gemma SEA-LION v4", // i18n-ignore
            slug: "sealion/aisingapore/Gemma-SEA-LION-v4-27B-IT"
        },
        free: { kind: "free", note: "A recurring free tier, rate limited rather than metered." }
    },
    {
        slug: "agnes",
        name: "Agnes AI",
        kind: "lab",
        envVar: "AGNES_API_KEY",
        summary: "The Agnes models from Sapiens AI, served on their own platform.",
        docsUrl: "https://platform.agnes-ai.com",
        outsideIndex: true,
        baseUrl: "https://apihub.agnes-ai.com/v1",
        wire: "openai",
        defaultModel: { label: "Agnes 2.0 Flash", slug: "agnes/agnes-2.0-flash" } // i18n-ignore
    },
    {
        slug: "aion",
        name: "Aion Labs",
        kind: "gateway",
        envVar: "AION_API_KEY",
        summary: "An aggregator whose free models change with its catalog.",
        docsUrl: "https://aionlabs.ai",
        outsideIndex: true,
        baseUrl: "https://api.aionlabs.ai/v1",
        wire: "openai",
        defaultModel: { label: "Aion 1.0 Mini", slug: "aion/aion-labs/aion-1.0-mini" } // i18n-ignore
    },
    {
        slug: "reka",
        name: "Reka",
        kind: "lab",
        envVar: "REKA_API_KEY",
        summary: "Reka's own multimodal models, on prepaid credit.",
        docsUrl: "https://docs.reka.ai",
        keyUrl: "https://platform.reka.ai",
        outsideIndex: true,
        baseUrl: "https://api.reka.ai/v1",
        wire: "openai",
        defaultModel: { label: "Reka Flash 3", slug: "reka/reka-flash-3" } // i18n-ignore
    },
    {
        slug: "zhipu",
        name: "Zhipu BigModel",
        kind: "lab",
        envVar: "BIGMODEL_API_KEY",
        summary: "The GLM models on Zhipu's mainland China platform.",
        docsUrl: "https://docs.bigmodel.cn",
        keyUrl: "https://open.bigmodel.cn/usercenter/apikeys",
        outsideIndex: true,
        baseUrl: "https://open.bigmodel.cn/api/paas/v4",
        wire: "openai",
        defaultModel: { label: "GLM 4.5 Flash (BigModel)", slug: "zhipu/glm-4.5-flash" }, // i18n-ignore
        free: { kind: "free", note: "Its Flash models are free to call." }
    },
    {
        slug: "qianfan",
        name: "Baidu Qianfan",
        kind: "lab",
        envVar: "QIANFAN_API_KEY",
        summary: "Baidu's ERNIE models and others hosted on Qianfan.",
        docsUrl: "https://cloud.baidu.com/doc/qianfan-api/index.html",
        outsideIndex: true,
        baseUrl: "https://qianfan.baidubce.com/v2",
        wire: "openai",
        defaultModel: { label: "ERNIE 4.5 Turbo", slug: "qianfan/ernie-4.5-turbo-128k" } // i18n-ignore
    },
    {
        slug: "xfyun",
        name: "iFlytek Spark",
        kind: "lab",
        envVar: "XFYUN_API_KEY",
        summary: "iFlytek's Spark models over its OpenAI-compatible endpoint.",
        docsUrl: "https://www.xfyun.cn/doc/spark/HTTP%E8%B0%83%E7%94%A8%E6%96%87%E6%A1%A3.html",
        outsideIndex: true,
        baseUrl: "https://spark-api-open.xf-yun.com/v1",
        wire: "openai",
        defaultModel: { label: "Spark Lite", slug: "xfyun/lite" }, // i18n-ignore
        free: { kind: "free", note: "Its Lite model is free to call." }
    },
    {
        slug: "zenifra",
        name: "Zenifra",
        kind: "gateway",
        envVar: "ZENIFRA_AI_API_KEY",
        summary: "Open models behind one key, billed in Brazil.",
        docsUrl: "https://docs.zenifra.com",
        baseUrl: "https://ai.zenifra.com/v1",
        wire: "openai",
        defaultModel: { label: "Qwen3.8 Flash (Zenifra)", slug: "zenifra/zenifra/qwen3.8-flash" } // i18n-ignore
    },
    {
        slug: "ppio",
        name: "PPIO",
        kind: "host",
        envVar: "PPIO_API_KEY",
        summary: "Open models hosted for fast, low-cost calls.",
        docsUrl: "https://ppio.com/docs/models/reference-llm-create-chat-completion",
        outsideIndex: true,
        baseUrl: "https://api.ppio.com/openai/v1",
        wire: "openai",
        defaultModel: { label: "Kimi K3.2 Flash (PPIO)", slug: "ppio/moonshotai/kimi-k3.2-flash" } // i18n-ignore
    },
    {
        slug: "eurouter",
        name: "EUrouter",
        kind: "gateway",
        envVar: "EUROUTER_API_KEY",
        summary: "Many models behind one key, routed in Europe.",
        docsUrl: "https://www.eurouter.ai/docs",
        outsideIndex: true,
        baseUrl: "https://api.eurouter.ai/v1",
        wire: "openai",
        defaultModel: { label: "GLM-5.2 (EUrouter)", slug: "eurouter/glm-5.2" } // i18n-ignore
    },
    {
        slug: "publicai",
        name: "Public AI",
        kind: "host",
        envVar: "PUBLICAI_API_KEY",
        summary: "Public and sovereign open models.",
        docsUrl: "https://platform.publicai.co/docs",
        outsideIndex: true,
        baseUrl: "https://api.publicai.co/v1",
        wire: "openai",
        defaultModel: { label: "SEA-LION 27B (Public AI)", slug: "publicai/aisingapore/Qwen-SEA-LION-v4.5-27B-IT" } // i18n-ignore
    },
    {
        slug: "kyma",
        name: "Kyma",
        kind: "gateway",
        envVar: "KYMA_API_KEY",
        summary: "Open and frontier models behind one key.",
        docsUrl: "https://docs.kymaapi.com/api-reference/chat-completions",
        outsideIndex: true,
        baseUrl: "https://kymaapi.com/v1",
        wire: "openai",
        defaultModel: { label: "Qwen3.8 27B (Kyma)", slug: "kyma/qwen3.8-27b" } // i18n-ignore
    },
    {
        slug: "libertai",
        name: "LibertAI",
        kind: "host",
        envVar: "LIBERTAI_API_KEY",
        summary: "Open models on a decentralized network.",
        docsUrl: "https://docs.libertai.io/apis/text/",
        outsideIndex: true,
        baseUrl: "https://api.libertai.io/v1",
        wire: "openai",
        defaultModel: { label: "Qwen3.8 27B (LibertAI)", slug: "libertai/qwen3.8-27b" } // i18n-ignore
    },
    {
        slug: "celeris",
        name: "Celeris",
        kind: "host",
        envVar: "CELERIS_API_KEY",
        summary: "Fast inference for its own Celeris model.",
        docsUrl: "https://docs.celeris.ai/quickstart",
        probe: "https://inference.celeris.ai/celeris-1/v1/models",
        outsideIndex: true,
        baseUrl: "https://inference.celeris.ai/celeris-1/v1",
        wire: "openai",
        defaultModel: { label: "Celeris 1", slug: "celeris/celeris-1" } // i18n-ignore
    },
    {
        slug: "cometapi",
        name: "CometAPI",
        kind: "gateway",
        envVar: "COMETAPI_API_KEY",
        summary: "Models from many labs behind one key.",
        docsUrl: "https://apidoc.cometapi.com/api/text/chat",
        probe: "https://api.cometapi.com/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.cometapi.com/v1",
        wire: "openai",
        defaultModel: { label: "GPT-6.1 Sol (CometAPI)", slug: "cometapi/gpt-6.1-sol" } // i18n-ignore
    },
    {
        slug: "parasail",
        name: "Parasail",
        kind: "host",
        envVar: "PARASAIL_API_KEY",
        summary: "Open models on serverless or dedicated hardware.",
        docsUrl: "https://docs.parasail.io/parasail-docs/quickstart/serverless",
        probe: "https://api.parasail.io/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.parasail.io/v1",
        wire: "openai",
        defaultModel: { label: "Llama 3.2 3B (Parasail)", slug: "parasail/parasail-llama-32-3b-instruct" } // i18n-ignore
    },
    {
        slug: "routerplex",
        name: "RouterPlex",
        kind: "gateway",
        envVar: "ROUTERPLEX_API_KEY",
        summary: "Chat models from many labs behind one key.",
        docsUrl: "https://docs.routerplex.com/chat-completions",
        outsideIndex: true,
        baseUrl: "https://api.routerplex.com/v1",
        wire: "openai",
        defaultModel: { label: "Claude Sonnet 4.6 (RouterPlex)", slug: "routerplex/claude-sonnet-4-6" } // i18n-ignore
    },
    {
        slug: "sail",
        name: "Sail Research",
        kind: "host",
        envVar: "SAIL_API_KEY",
        summary: "Open models priced for long agent runs.",
        docsUrl: "https://docs.sailresearch.com/quickstart",
        probe: "https://api.sailresearch.com/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.sailresearch.com/v1",
        wire: "openai",
        defaultModel: { label: "GLM-5.3 (Sail)", slug: "sail/zai-org/GLM-5.3" } // i18n-ignore
    },
    {
        slug: "neosantara",
        name: "Neosantara",
        kind: "gateway",
        envVar: "NEOSANTARA_API_KEY",
        summary: "Models from many labs, served from Indonesia.",
        docsUrl: "https://docs.neosantara.xyz/id/quickstart",
        outsideIndex: true,
        baseUrl: "https://api.neosantara.xyz/v1",
        wire: "openai",
        defaultModel: { label: "GLM-5 (Neosantara)", slug: "neosantara/glm-5" } // i18n-ignore
    },
    {
        slug: "prism",
        name: "Prism",
        kind: "host",
        envVar: "PRISM_API_KEY",
        summary: "Open models served through one endpoint.",
        docsUrl: "https://docs.prisminference.com",
        outsideIndex: true,
        baseUrl: "https://api.prisminference.com/v1",
        wire: "openai",
        defaultModel: { label: "DeepSeek V4.1 Flash (Prism)", slug: "prism/deepseek-v4.1-flash" } // i18n-ignore
    },
    {
        slug: "onysoft",
        name: "Onysoft AI Gateway",
        kind: "gateway",
        envVar: "ONYSOFT_API_KEY",
        summary: "Many models behind one key, billed in Turkish lira.",
        docsUrl: "https://api.onysoft.com/docs",
        probe: "https://api.onysoft.com/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.onysoft.com/v1",
        wire: "openai",
        defaultModel: { label: "Claude Haiku 5.5 (Onysoft)", slug: "onysoft/anthropic/claude-haiku-5.5" } // i18n-ignore
    },
    {
        slug: "hicap",
        name: "Hicap",
        kind: "gateway",
        envVar: "HICAP_API_KEY",
        summary: "Frontier models behind one key, with spend tracked.",
        docsUrl: "https://docs.hicap.ai/api-reference/introduction",
        outsideIndex: true,
        baseUrl: "https://api.hicap.ai/v1",
        wire: "openai",
        keyHeader: "api-key",
        requires: 2,
        defaultModel: { label: "GPT-5 (Hicap)", slug: "hicap/gpt-5" } // i18n-ignore
    },
    {
        slug: "asksage",
        name: "Ask Sage",
        kind: "gateway",
        envVar: "ASKSAGE_API_KEY",
        summary: "Models for government and regulated teams.",
        docsUrl: "https://docs.asksage.ai/api-documentation/OpenAI-Compatibility-Guide/",
        outsideIndex: true,
        baseUrl: "https://api.asksage.ai/server/openai/v1",
        wire: "openai",
        defaultModel: { label: "GPT-6 Astra (Ask Sage)", slug: "asksage/gpt-6-astra" } // i18n-ignore
    },
    {
        slug: "qwencloud",
        name: "Qwen Cloud",
        kind: "lab",
        envVar: "QWENCLOUD_API_KEY",
        summary: "The Qwen models on Alibaba's newer platform.",
        docsUrl: "https://docs.qwencloud.com/developer-guides/getting-started/introduction",
        probe: "https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1/models",
        outsideIndex: true,
        baseUrl: "https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1",
        wire: "openai",
        defaultModel: { label: "Qwen4 Max (Qwen Cloud)", slug: "qwencloud/qwen4-max" } // i18n-ignore
    },
    {
        slug: "ai21",
        name: "AI21",
        kind: "lab",
        envVar: "AI21_API_KEY",
        summary: "The Jamba models, made for long documents.",
        docsUrl: "https://docs.ai21.com/reference/jamba-1-6-api-ref",
        outsideIndex: true,
        baseUrl: "https://api.ai21.com/studio/v1",
        wire: "openai",
        defaultModel: { label: "Jamba Large (AI21)", slug: "ai21/jamba-large" } // i18n-ignore
    },
    {
        slug: "alayanew",
        name: "Alaya NeW",
        kind: "host",
        envVar: "ALAYANEW_API_KEY",
        summary: "Open models hosted in China.",
        docsUrl: "https://docs.alayanew.com",
        probe: "https://token.alayanew.com/v1/models",
        outsideIndex: true,
        baseUrl: "https://token.alayanew.com/v1",
        wire: "openai",
        defaultModel: { label: "GLM-5.1 (Alaya NeW)", slug: "alayanew/glm-5.1" } // i18n-ignore
    },
    {
        slug: "apertis",
        name: "Apertis",
        kind: "gateway",
        envVar: "APERTIS_API_KEY",
        summary: "Models from many labs behind one key.",
        docsUrl: "https://docs.apertis.ai/api/text-generation/chat-completions",
        probe: "https://api.apertis.ai/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.apertis.ai/v1",
        wire: "openai",
        defaultModel: { label: "Claude Sonnet 4.6 (Apertis)", slug: "apertis/claude-sonnet-4-6" } // i18n-ignore
    },
    {
        slug: "apipie",
        name: "APIpie",
        kind: "gateway",
        envVar: "APIPIE_API_KEY",
        summary: "Models from many providers behind one key.",
        docsUrl: "https://apipie.ai/docs/Features/Completions",
        outsideIndex: true,
        baseUrl: "https://apipie.ai/v1",
        wire: "openai",
        defaultModel: { label: "GPT-4o mini (APIpie)", slug: "apipie/gpt-4o-mini" } // i18n-ignore
    },
    {
        slug: "avian",
        name: "Avian",
        kind: "host",
        envVar: "AVIAN_API_KEY",
        summary: "Fast inference for open models.",
        docsUrl: "https://avian.io/docs",
        outsideIndex: true,
        baseUrl: "https://api.avian.io/v1",
        wire: "openai",
        defaultModel: { label: "DeepSeek V4.1 Flash (Avian)", slug: "avian/deepseek/deepseek-v4.1-flash" } // i18n-ignore
    },
    {
        slug: "clfaigateway",
        name: "CLF AI Gateway",
        kind: "gateway",
        envVar: "CLF_AI_GATEWAY_API_KEY",
        summary: "Open and frontier models behind one key.",
        docsUrl: "https://clfaigateway.dev/docs",
        probe: "https://api.clfaigateway.dev/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.clfaigateway.dev/v1",
        wire: "openai",
        defaultModel: { label: "GLM-5.3 (CLF AI Gateway)", slug: "clfaigateway/glm-5.3" } // i18n-ignore
    },
    {
        slug: "darkbloom",
        name: "Darkbloom",
        kind: "host",
        envVar: "DARKBLOOM_API_KEY",
        summary: "Private inference on a network of Macs.",
        docsUrl: "https://docs.darkbloom.dev",
        probe: "https://api.darkbloom.dev/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.darkbloom.dev/v1",
        wire: "openai",
        defaultModel: { label: "Qwen3.8 27B (Darkbloom)", slug: "darkbloom/EigenLabs/Qwen3.8-27B-4bit-mtp" } // i18n-ignore
    },
    {
        slug: "featherless",
        name: "Featherless",
        kind: "host",
        envVar: "FEATHERLESS_API_KEY",
        summary: "Thousands of open models, served on demand.",
        docsUrl: "https://featherless.ai/docs/quickstart-guide",
        outsideIndex: true,
        baseUrl: "https://api.featherless.ai/v1",
        wire: "openai",
        defaultModel: { label: "GLM-5.4 (Featherless)", slug: "featherless/zai-org/GLM-5.4" } // i18n-ignore
    },
    {
        slug: "gondola",
        name: "Gondola",
        kind: "gateway",
        envVar: "GONDOLA_API_KEY",
        summary: "Text, image and voice models behind one key.",
        docsUrl: "https://gondola-ai.com/guides",
        outsideIndex: true,
        baseUrl: "https://api.gondola-ai.com/v1",
        wire: "openai",
        defaultModel: { label: "Claude Sonnet 5 (Gondola)", slug: "gondola/claude-sonnet-5" } // i18n-ignore
    },
    {
        slug: "hyperbolic",
        name: "Hyperbolic",
        kind: "host",
        envVar: "HYPERBOLIC_API_KEY",
        summary: "Open models on rented GPUs.",
        docsUrl: "https://docs.hyperbolic.ai/inference/text-apis",
        probe: "https://api.hyperbolic.ai/inference/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.hyperbolic.ai/inference/v1",
        wire: "openai",
        defaultModel: { label: "GLM-5.3 Flash (Hyperbolic)", slug: "hyperbolic/glm-5.3-flash" } // i18n-ignore
    },
    {
        slug: "kindo",
        name: "Kindo",
        kind: "gateway",
        envVar: "KINDO_API_KEY",
        summary: "Governed models for security and operations teams.",
        docsUrl: "https://docs.kindo.ai/apis/chat-completions/quickstart/",
        probe: "https://api.kindo.ai/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.kindo.ai/v1",
        wire: "openai",
        defaultModel: { label: "Claude Sonnet 4.5 (Kindo)", slug: "kindo/claude-sonnet-4-5-20250929" } // i18n-ignore
    },
    {
        slug: "levanto",
        name: "Levanto",
        kind: "gateway",
        envVar: "LEVANTO_API_KEY",
        summary: "A router that picks a model for each prompt.",
        docsUrl: "https://docs.levanto.ai/llms/introduction",
        probe: "https://api.levanto.ai/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.levanto.ai/v1",
        wire: "openai",
        defaultModel: { label: "Auto (Levanto)", slug: "levanto/auto" } // i18n-ignore
    },
    {
        slug: "nscale",
        name: "Nscale",
        kind: "host",
        envVar: "NSCALE_API_KEY",
        summary: "Serverless open models, hosted in Europe.",
        docsUrl: "https://docs.nscale.com/api-reference/inference/create-a-chat-completion",
        probe: "https://inference.api.nscale.com/v1/models",
        outsideIndex: true,
        baseUrl: "https://inference.api.nscale.com/v1",
        wire: "openai",
        defaultModel: { label: "Qwen3.8 27B (Nscale)", slug: "nscale/Qwen/Qwen3.8-27B" } // i18n-ignore
    },
    {
        slug: "ocoolai",
        name: "ocoolAI",
        kind: "gateway",
        envVar: "OCOOLAI_API_KEY",
        summary: "Models from many labs, billed in China.",
        docsUrl: "https://docs.ocoolai.com/",
        probe: "https://one.ocoolai.com/v1/models",
        outsideIndex: true,
        baseUrl: "https://one.ocoolai.com/v1",
        wire: "openai",
        defaultModel: { label: "GPT-4o (ocoolAI)", slug: "ocoolai/gpt-4o" } // i18n-ignore
    },
    {
        slug: "perplexity-orchestrator",
        name: "Perplexity Orchestrator",
        kind: "gateway",
        envVar: "PERPLEXITY_ORCHESTRATOR_API_KEY",
        summary: "Any lab's model through Perplexity, with failover.",
        docsUrl: "https://docs.perplexity.ai/docs/orchestrator/quickstart",
        probe: "https://api.perplexity.ai/orchestrator/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.perplexity.ai/orchestrator/v1",
        wire: "openai",
        defaultModel: { label: "GPT-6 Luna (Perplexity Orchestrator)", slug: "perplexity-orchestrator/openai/gpt-6-luna" } // i18n-ignore
    },
    {
        slug: "pleumrouter",
        name: "PleumRouter",
        kind: "gateway",
        envVar: "PLEUM_API_KEY",
        summary: "Models from many labs behind one key.",
        docsUrl: "https://router.pleum.ai/docs/api/chat-completions",
        outsideIndex: true,
        baseUrl: "https://apirouter.pleum.ai/v1",
        wire: "openai",
        defaultModel: { label: "GPT-5.5 (PleumRouter)", slug: "pleumrouter/gpt-5.5" } // i18n-ignore
    },
    {
        slug: "relace",
        name: "Relace",
        kind: "host",
        envVar: "RELACE_API_KEY",
        summary: "Open models tuned for coding agents.",
        docsUrl: "https://docs.relace.ai/docs/open-models/quickstart",
        outsideIndex: true,
        baseUrl: "https://models.relace.ai/v1",
        wire: "openai",
        defaultModel: { label: "DeepSeek V4.1 Flash (Relace)", slug: "relace/deepseek-ai/DeepSeek-V4.1-Flash-1214" } // i18n-ignore
    },
    {
        slug: "resetdata",
        name: "ResetData",
        kind: "host",
        envVar: "RESETDATA_API_KEY",
        summary: "Open models hosted in Australia.",
        docsUrl: "https://docs.resetdata.ai/guides/chat-completions/",
        probe: "https://api.resetdata.ai/api/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.resetdata.ai/api/v1",
        wire: "openai",
        defaultModel: { label: "GLM-5.3 (ResetData)", slug: "resetdata/zai/glm-5.3" } // i18n-ignore
    },
    {
        slug: "ramp-router",
        name: "Ramp Router",
        kind: "gateway",
        envVar: "RAMP_ROUTER_API_KEY",
        summary: "Picks the cheapest model good enough for the job.",
        docsUrl: "https://docs.router.com/production/connect",
        probe: "https://api.router.com/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.router.com/v1",
        wire: "openai",
        defaultModel: { label: "GPT-6 Luna (Ramp Router)", slug: "ramp-router/gpt-6-luna" } // i18n-ignore
    },
    {
        slug: "sophnet",
        name: "SophNet",
        kind: "host",
        envVar: "SOPHNET_API_KEY",
        summary: "Open models hosted in China.",
        docsUrl: "https://sophnet.com/docs/component/functionCall.html",
        outsideIndex: true,
        baseUrl: "https://www.sophnet.com/api/open-apis/v1",
        wire: "openai",
        defaultModel: { label: "DeepSeek R1 (SophNet)", slug: "sophnet/DeepSeek-R1" } // i18n-ignore
    },
    {
        slug: "telnyx",
        name: "Telnyx",
        kind: "host",
        envVar: "TELNYX_API_KEY",
        summary: "Open models next to a phone and messaging network.",
        docsUrl: "https://developers.telnyx.com/docs/inference/getting-started",
        probe: "https://api.telnyx.com/v2/ai/openai/models",
        outsideIndex: true,
        baseUrl: "https://api.telnyx.com/v2/ai/openai",
        wire: "openai",
        defaultModel: { label: "GLM-5.3 Flash (Telnyx)", slug: "telnyx/zai-org/GLM-5.3-Flash" } // i18n-ignore
    },
    {
        slug: "tensormesh",
        name: "Tensormesh",
        kind: "host",
        envVar: "TENSORMESH_API_KEY",
        summary: "Open models with cheap repeated context.",
        docsUrl: "https://docs.tensormesh.ai",
        outsideIndex: true,
        baseUrl: "https://serverless.tensormesh.ai/v1",
        wire: "openai",
        defaultModel: { label: "gpt-oss 120B (Tensormesh)", slug: "tensormesh/openai/gpt-oss-120b" } // i18n-ignore
    },
    {
        slug: "tetrate",
        name: "Tetrate Agent Router",
        kind: "gateway",
        envVar: "TETRATE_API_KEY",
        summary: "Many models behind one key, with routing.",
        docsUrl: "https://docs.tetrate.ai/agent-router-service/quickstarts/build-a-chat-app",
        probe: "https://api.router.tetrate.ai/v1/models",
        outsideIndex: true,
        baseUrl: "https://api.router.tetrate.ai/v1",
        wire: "openai",
        defaultModel: { label: "GPT-5.6 Terra (Tetrate Agent Router)", slug: "tetrate/gpt-5.6-terra" } // i18n-ignore
    },
    {
        slug: "tokendance",
        name: "TokenDance",
        kind: "gateway",
        envVar: "TOKENDANCE_API_KEY",
        summary: "Chinese open models behind one key.",
        docsUrl: "https://tokendance.space/docs/protocol-openai-chat-completions.md",
        outsideIndex: true,
        baseUrl: "https://tokendance.space/gateway/v1",
        wire: "openai",
        defaultModel: { label: "GLM-5 (TokenDance)", slug: "tokendance/glm-5" } // i18n-ignore
    },
    {
        slug: "unbound",
        name: "Unbound",
        kind: "gateway",
        envVar: "UNBOUND_API_KEY",
        summary: "A gateway that watches what coding agents send.",
        docsUrl: "https://docs.getunbound.ai/llm-gateway/tools/librechat",
        outsideIndex: true,
        baseUrl: "https://api.getunbound.ai/v1",
        wire: "openai",
        defaultModel: { label: "Claude Sonnet 4.6 (Unbound)", slug: "unbound/claude-sonnet-4-6" } // i18n-ignore
    },
    {
        slug: "xfyun-coding-plan",
        name: "iFlytek Coding Plan",
        kind: "lab",
        envVar: "ASTRON_CODING_API_KEY",
        summary: "A flat monthly coding plan from iFlytek.",
        docsUrl: "https://www.xfyun.cn/doc/spark/CodingPlan.html",
        probe: "https://maas-coding-api.cn-huabei-1.xf-yun.com/v2/models",
        outsideIndex: true,
        baseUrl: "https://maas-coding-api.cn-huabei-1.xf-yun.com/v2",
        wire: "openai",
        defaultModel: { label: "Astron Code (iFlytek Coding Plan)", slug: "xfyun-coding-plan/astron-code-latest" } // i18n-ignore
    }
];

/** The sentence that says what kind of thing a provider is. */
const KIND_SENTENCE: Record<ProviderKind, (name: string) => string> = {
    lab: (name) =>
        `Connects your ${name} account so agents can run on the models it trains and serves itself.`,
    host: (name) =>
        `Connects ${name}, which serves open models on its own hardware rather than training them.`,
    gateway: (name) =>
        `Routes agent runs through ${name}, which serves models from several providers behind one credential.`,
    listed: (name) => `Connects ${name} so agents can run on the models it serves.`
};

/** The line every one of them ends on, since it is true of every one of them. */
const HANDLING =
    "The key is held here and handed to a run over an authenticated call, never copied into your repositories.";

/** One provider's description, assembled rather than written out. */
export function describe(seed: ModelProviderSeed): string {
    // A service that is gone connects nothing: its summary says so, alone.
    if (seed.status?.reason === "shutdown") return seed.summary;
    const billing =
        seed.kind === "gateway"
            ? `Usage is billed by ${seed.name} directly.`
            : `Usage is billed by ${seed.name} directly, and Polaris adds nothing to that bill.`;
    return [KIND_SENTENCE[seed.kind](seed.name), HANDLING, billing, seed.free?.note]
        .filter(Boolean)
        .join(" ");
}

/** The tail as marketplace entries, for the registry to append to the nine it
 *  writes out by hand. */
export const SEEDED_MODEL_INTEGRATIONS: readonly IntegrationCatalogEntry[] =
    MODEL_PROVIDER_SEEDS.map((seed) => ({
        slug: seed.slug,
        name: seed.name,
        category: "Models" as const,
        summary: seed.summary,
        description: describe(seed),
        docsUrl: seed.docsUrl,
        setupLinks: seed.keyUrl ? [{ label: "Create an API key", url: seed.keyUrl }] : undefined, // i18n-ignore
        requiresApiKey: true,
        defaultModel: seed.defaultModel,
        freeTier: seed.free
    }));
