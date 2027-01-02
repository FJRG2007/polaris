/**
 * The fetch the AI SDK's OpenAI providers are handed: what differs between
 * their requests and Polaris is settled here.
 */

/** Models the gateway chooses for itself when none is named in the body. */
const OPTIONAL_MODEL = /\/(images\/generations|audio\/speech|audio\/transcriptions)$/;

type Body = Record<string, unknown>;

function jsonBody(init: RequestInit | undefined): Body | null {
    if (typeof init?.body !== "string") return null;
    try {
        return JSON.parse(init.body) as Body;
    } catch {
        return null;
    }
}

/** The request as the gateway should read it. */
function adjust(url: string, init: RequestInit | undefined): RequestInit | undefined {
    if (!init) return init;
    if (OPTIONAL_MODEL.test(url)) {
        if (typeof FormData !== "undefined" && init.body instanceof FormData && init.body.get("model") === "auto") {
            const form = new FormData();
            for (const [name, value] of init.body.entries()) if (name !== "model") form.append(name, value);
            return { ...init, body: form };
        }
        const body = jsonBody(init);
        if (body?.model !== "auto") return init;
        const { model: _model, ...rest } = body;
        return { ...init, body: JSON.stringify(rest) };
    }
    const body = jsonBody(init);
    const format = body?.response_format as { type?: string; json_schema?: { schema?: unknown; }; } | undefined;
    if (!body || format?.type !== "json_schema" || !Array.isArray(body.messages)) return init;
    // A server or model without JSON schema support ignores response_format, so it is also said in words.
    const instruction = {
        role: "system",
        content: `Answer with a single JSON value and nothing else. It must fit this JSON Schema: ${JSON.stringify(format.json_schema?.schema)}`
    };
    return { ...init, body: JSON.stringify({ ...body, messages: [instruction, ...body.messages] }) };
}

/** Whether a 404 is the gateway saying so, rather than a server without the address. */
async function isEnvelope(response: Response): Promise<boolean> {
    const body = (await response
        .clone()
        .json()
        .catch(() => null)) as { error?: { type?: unknown; }; } | null;
    return typeof body?.error?.type === "string";
}

export function gatewayFetch(options: {
    base: string;
    legacy: string | null;
    apiKey: string | undefined;
    fetch?: typeof fetch | undefined;
}): typeof fetch {
    const send = options.fetch ?? ((input, init) => fetch(input, init));
    let old = false;
    return async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        const headers = new Headers(init?.headers);
        if (!options.apiKey) headers.delete("authorization");
        // A redirect would carry the key to wherever it points.
        const request: RequestInit = { ...adjust(url, init), headers, redirect: "manual" };
        const older = (address: string) => (options.legacy ? address.replace(options.base, options.legacy) : address);

        let response = await send(old ? older(url) : url, request);
        if (response.status === 404 && !old && options.legacy && !(await isEnvelope(response))) {
            response = await send(older(url), request);
            if (response.status !== 404 || (await isEnvelope(response))) old = true;
        }
        // Vectors need a model the server knows; one that cannot choose is asked for a common one.
        const body = jsonBody(request);
        if (response.status === 404 && url.endsWith("/embeddings") && body?.model === "auto") {
            response = await send(old ? older(url) : url, {
                ...request,
                body: JSON.stringify({ ...body, model: "text-embedding-3-small" })
            });
        }
        return response;
    };
}
