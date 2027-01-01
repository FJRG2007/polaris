/**
 * Where Polar sends a chat for each provider in the catalog's tail
 * (`model-providers.ts`), and which wire format it speaks there.
 *
 * Copied from https://models.dev/api.json on 2026-11-10: each provider's `api`
 * field, kept where its `npm` field is `@ai-sdk/openai-compatible` (the OpenAI
 * chat API) or `@ai-sdk/anthropic` (the Anthropic messages API). Two providers
 * whose index entry names their own SDK instead are added by hand from the
 * endpoint Polaris already checks their keys against (`probe` in
 * `model-providers.ts`, less its `/models`): Together, whose API is
 * OpenAI-compatible, and Mistral, served by its own AI SDK provider.
 *
 * The tail after Mistral is free-tier providers, each at the base URL it
 * documents (read 2026-11-30), every one an OpenAI chat API. Cohere's is its documented compatibility endpoint. Cloudflare
 * Workers AI is the one whose address depends on the key (`endpointForKey`).
 *
 * A provider absent from here, and from the nine Polar has always called, is
 * one Polar cannot reach yet; its keys still serve agent runs.
 */

export interface ProviderEndpoint {
    /** `responses` is the OpenAI Responses API. */
    api: "openai" | "anthropic" | "mistral" | "responses";
    baseUrl: string;
}

// i18n-ignore: endpoints, never shown.
export const PROVIDER_ENDPOINTS: Readonly<Record<string, ProviderEndpoint>> = {
    zai: { api: "openai", baseUrl: "https://api.z.ai/api/paas/v4" },
    minimax: { api: "anthropic", baseUrl: "https://api.minimax.io/anthropic/v1" },
    alibaba: { api: "openai", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" },
    upstage: { api: "openai", baseUrl: "https://api.upstage.ai/v1/solar" },
    inception: { api: "openai", baseUrl: "https://api.inceptionlabs.ai/v1" },
    arcee: { api: "openai", baseUrl: "https://api.arcee.ai/api/v1" },
    longcat: { api: "openai", baseUrl: "https://api.longcat.chat/openai" },
    sarvam: { api: "openai", baseUrl: "https://api.sarvam.ai/v1" },
    "stepfun-ai": { api: "openai", baseUrl: "https://api.stepfun.ai/v1" },
    xiaomi: { api: "openai", baseUrl: "https://api.xiaomimimo.com/v1" },
    volcengine: { api: "openai", baseUrl: "https://ark.cn-beijing.volces.com/api/v3" },
    modelscope: { api: "openai", baseUrl: "https://api-inference.modelscope.cn/v1" },
    "fireworks-ai": { api: "openai", baseUrl: "https://api.fireworks.ai/inference/v1" },
    nebius: { api: "openai", baseUrl: "https://api.tokenfactory.nebius.com/v1" },
    huggingface: { api: "openai", baseUrl: "https://router.huggingface.co/v1" },
    nvidia: { api: "openai", baseUrl: "https://integrate.api.nvidia.com/v1" },
    baseten: { api: "openai", baseUrl: "https://inference.baseten.co/v1" },
    "ollama-cloud": { api: "openai", baseUrl: "https://ollama.com/v1" },
    siliconflow: { api: "openai", baseUrl: "https://api.siliconflow.com/v1" },
    "novita-ai": { api: "openai", baseUrl: "https://api.novita.ai/openai" },
    chutes: { api: "openai", baseUrl: "https://llm.chutes.ai/v1" },
    scaleway: { api: "openai", baseUrl: "https://api.scaleway.ai/v1" },
    ovhcloud: { api: "openai", baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1" },
    wandb: { api: "openai", baseUrl: "https://api.inference.wandb.ai/v1" },
    friendli: { api: "openai", baseUrl: "https://api.friendli.ai/serverless/v1" },
    hetzner: { api: "openai", baseUrl: "https://inference.hetzner.com/api/v1" },
    tinfoil: { api: "openai", baseUrl: "https://inference.tinfoil.sh/v1" },
    vultr: { api: "openai", baseUrl: "https://api.vultrinference.com/v1" },
    crusoe: { api: "openai", baseUrl: "https://api.inference.crusoecloud.com/v1" },
    gmicloud: { api: "openai", baseUrl: "https://api.gmi-serving.com/v1" },
    "io-net": { api: "openai", baseUrl: "https://api.intelligence.io.solutions/api/v1" },
    berget: { api: "openai", baseUrl: "https://api.berget.ai/v1" },
    requesty: { api: "openai", baseUrl: "https://router.requesty.ai/v1" },
    zenmux: { api: "openai", baseUrl: "https://zenmux.ai/api/v1" },
    "nano-gpt": { api: "openai", baseUrl: "https://nano-gpt.com/api/v1" },
    kilo: { api: "openai", baseUrl: "https://api.kilo.ai/api/gateway" },
    llmgateway: { api: "openai", baseUrl: "https://api.llmgateway.io/v1" },
    poe: { api: "openai", baseUrl: "https://api.poe.com/v1" },
    helicone: { api: "openai", baseUrl: "https://ai-gateway.helicone.ai/v1" },
    fastrouter: { api: "openai", baseUrl: "https://go.fastrouter.ai/api/v1" },
    anyapi: { api: "openai", baseUrl: "https://api.anyapi.ai/v1" },
    unorouter: { api: "openai", baseUrl: "https://api.unorouter.com/v1" },
    orcarouter: { api: "openai", baseUrl: "https://api.orcarouter.ai/v1" },
    synthetic: { api: "openai", baseUrl: "https://api.synthetic.new/openai/v1" },
    opencode: { api: "openai", baseUrl: "https://opencode.ai/inference/openai/v1" },
    "opencode-go": { api: "openai", baseUrl: "https://opencode.ai/inference/go/openai/v1" },
    cortecs: { api: "openai", baseUrl: "https://api.cortecs.ai/v1" },
    edenai: { api: "openai", baseUrl: "https://api.edenai.run/v3" },
    "cline-pass": { api: "openai", baseUrl: "https://api.cline.bot/api/v1" },
    togetherai: { api: "openai", baseUrl: "https://api.together.xyz/v1" },
    mistral: { api: "mistral", baseUrl: "https://api.mistral.ai/v1" },
    cohere: { api: "openai", baseUrl: "https://api.cohere.ai/compatibility/v1" },
    llm7: { api: "openai", baseUrl: "https://api.llm7.io/v1" },
    aihorde: { api: "openai", baseUrl: "https://oai.aihorde.net/v1" },
    pollinations: { api: "openai", baseUrl: "https://gen.pollinations.ai/v1" },
    routeway: { api: "openai", baseUrl: "https://api.routeway.ai/v1" },
    navy: { api: "openai", baseUrl: "https://api.navy/v1" },
    sealion: { api: "openai", baseUrl: "https://api.sea-lion.ai/v1" },
    agnes: { api: "openai", baseUrl: "https://apihub.agnes-ai.com/v1" },
    aion: { api: "openai", baseUrl: "https://api.aionlabs.ai/v1" },
    reka: { api: "openai", baseUrl: "https://api.reka.ai/v1" },
    zhipu: { api: "openai", baseUrl: "https://open.bigmodel.cn/api/paas/v4" },
    qianfan: { api: "openai", baseUrl: "https://qianfan.baidubce.com/v2" },
    xfyun: { api: "openai", baseUrl: "https://spark-api-open.xf-yun.com/v1" },
    // The index names Venice's own SDK, but its API is the OpenAI one at this
    // base URL (https://docs.venice.ai/llms.txt, read 2026-12-03).
    venice: { api: "openai", baseUrl: "https://api.venice.ai/api/v1" },
    // Both from their own docs (read 2026-12-13): Free.ai answers anonymous
    // calls too (https://free.ai/api/), Experiential takes a Bearer `xpl_` key
    // (https://docs.experientiallabs.ai/docs/quickstart).
    "free-ai": { api: "openai", baseUrl: "https://api.free.ai/v1" },
    experiential: { api: "openai", baseUrl: "https://api.experientiallabs.ai/v1" },
    // https://cantrustai.xyz/llms.txt (read 2026-12-14).
    cantrustai: { api: "openai", baseUrl: "https://api.cantrustai.xyz/v1" },
    // The index names an SDK of their own, or OpenAI's, for these; each answers
    // the OpenAI chat API at this address (asked without a key on 2026-12-31,
    // every one refused the call for the key and not for the path).
    vercel: { api: "openai", baseUrl: "https://ai-gateway.vercel.sh/v1" },
    deepinfra: { api: "openai", baseUrl: "https://api.deepinfra.com/v1/openai" },
    aihubmix: { api: "openai", baseUrl: "https://aihubmix.com/v1" },
    meta: { api: "openai", baseUrl: "https://api.meta.ai/v1" },
    infer: { api: "openai", baseUrl: "https://infer.flow7.org/v1" },
    // Perplexity's Agent API, which serves its own and other labs' models with
    // tools; its older chat API takes none (docs.perplexity.ai, 2026-12-31).
    "perplexity-agent": { api: "responses", baseUrl: "https://api.perplexity.ai/v1" },
    // Each from its own documentation, read 2027-01-01.
    concentrate: { api: "openai", baseUrl: "https://api.concentrate.ai/v1" },
    "merge-gateway": { api: "openai", baseUrl: "https://api-gateway.merge.dev/v1/openai" },
    neosmith: { api: "openai", baseUrl: "https://router.neosmith.ai/v1" },
    vivgrid: { api: "openai", baseUrl: "https://api.vivgrid.com/v1" },
    "salad-cloud": { api: "openai", baseUrl: "https://ai.salad.cloud/v1" },
    zenifra: { api: "openai", baseUrl: "https://ai.zenifra.com/v1" },
    ppio: { api: "openai", baseUrl: "https://api.ppio.com/openai/v1" },
    eurouter: { api: "openai", baseUrl: "https://api.eurouter.ai/v1" },
    publicai: { api: "openai", baseUrl: "https://api.publicai.co/v1" },
    kyma: { api: "openai", baseUrl: "https://kymaapi.com/v1" },
    libertai: { api: "openai", baseUrl: "https://api.libertai.io/v1" },
    celeris: { api: "openai", baseUrl: "https://inference.celeris.ai/celeris-1/v1" },
    cometapi: { api: "openai", baseUrl: "https://api.cometapi.com/v1" },
    parasail: { api: "openai", baseUrl: "https://api.parasail.io/v1" },
    routerplex: { api: "openai", baseUrl: "https://api.routerplex.com/v1" },
    sail: { api: "openai", baseUrl: "https://api.sailresearch.com/v1" },
    neosantara: { api: "openai", baseUrl: "https://api.neosantara.xyz/v1" },
    prism: { api: "openai", baseUrl: "https://api.prisminference.com/v1" },
    onysoft: { api: "openai", baseUrl: "https://api.onysoft.com/v1" },
    // The account is filled in from the key (`endpointForKey`); the template
    // is kept here so the table names every provider Polar can call.
    "cloudflare-workers-ai": {
        api: "openai",
        baseUrl: "https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1"
    },
    hicap: { api: "openai", baseUrl: "https://api.hicap.ai/v1" },
    asksage: { api: "openai", baseUrl: "https://api.asksage.ai/server/openai/v1" },
    qwencloud: { api: "openai", baseUrl: "https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1" },
    ai21: { api: "openai", baseUrl: "https://api.ai21.com/studio/v1" },
    alayanew: { api: "openai", baseUrl: "https://token.alayanew.com/v1" },
    apertis: { api: "openai", baseUrl: "https://api.apertis.ai/v1" },
    apipie: { api: "openai", baseUrl: "https://apipie.ai/v1" },
    avian: { api: "openai", baseUrl: "https://api.avian.io/v1" },
    clfaigateway: { api: "openai", baseUrl: "https://api.clfaigateway.dev/v1" },
    darkbloom: { api: "openai", baseUrl: "https://api.darkbloom.dev/v1" },
    featherless: { api: "openai", baseUrl: "https://api.featherless.ai/v1" },
    gondola: { api: "openai", baseUrl: "https://api.gondola-ai.com/v1" },
    hyperbolic: { api: "openai", baseUrl: "https://api.hyperbolic.ai/inference/v1" },
    kindo: { api: "openai", baseUrl: "https://api.kindo.ai/v1" },
    levanto: { api: "openai", baseUrl: "https://api.levanto.ai/v1" },
    nscale: { api: "openai", baseUrl: "https://inference.api.nscale.com/v1" },
    ocoolai: { api: "openai", baseUrl: "https://one.ocoolai.com/v1" },
    "perplexity-orchestrator": { api: "openai", baseUrl: "https://api.perplexity.ai/orchestrator/v1" },
    pleumrouter: { api: "openai", baseUrl: "https://apirouter.pleum.ai/v1" },
    relace: { api: "openai", baseUrl: "https://models.relace.ai/v1" },
    resetdata: { api: "openai", baseUrl: "https://api.resetdata.ai/api/v1" },
    "ramp-router": { api: "openai", baseUrl: "https://api.router.com/v1" },
    sophnet: { api: "openai", baseUrl: "https://www.sophnet.com/api/open-apis/v1" },
    telnyx: { api: "openai", baseUrl: "https://api.telnyx.com/v2/ai/openai" },
    tensormesh: { api: "openai", baseUrl: "https://serverless.tensormesh.ai/v1" },
    tetrate: { api: "openai", baseUrl: "https://api.router.tetrate.ai/v1" },
    tokendance: { api: "openai", baseUrl: "https://tokendance.space/gateway/v1" },
    unbound: { api: "openai", baseUrl: "https://api.getunbound.ai/v1" },
    "xfyun-coding-plan": { api: "openai", baseUrl: "https://maas-coding-api.cn-huabei-1.xf-yun.com/v2" }
};

/** A Cloudflare account id: 32 hex characters. */
const CLOUDFLARE_ACCOUNT = /^[0-9a-f]{32}$/i;

/**
 * The endpoint one key reaches and the credential sent there. The same as the
 * table for every provider but Cloudflare Workers AI, whose key is stored as
 * "account_id:token": the account goes in the
 * address and only the token is sent. A Cloudflare key that does not read as
 * that is no endpoint at all, rather than a request to an address with the
 * account missing. Pure.
 */
export function endpointForKey(
    provider: string,
    secret: string
): { endpoint: ProviderEndpoint; apiKey: string } | null {
    const endpoint = PROVIDER_ENDPOINTS[provider];
    if (!endpoint) return null;
    if (provider !== "cloudflare-workers-ai") return { endpoint, apiKey: secret };
    const split = cloudflareKey(secret);
    if (!split) return null;
    return {
        endpoint: { ...endpoint, baseUrl: endpoint.baseUrl.replace("{account}", split.account) },
        apiKey: split.token
    };
}

/** A Cloudflare Workers AI key as its two parts, or null. Pure. */
export function cloudflareKey(secret: string): { account: string; token: string } | null {
    const at = secret.indexOf(":");
    if (at <= 0) return null;
    const account = secret.slice(0, at).trim();
    const token = secret.slice(at + 1).trim();
    if (!CLOUDFLARE_ACCOUNT.test(account) || !token) return null;
    return { account, token };
}
