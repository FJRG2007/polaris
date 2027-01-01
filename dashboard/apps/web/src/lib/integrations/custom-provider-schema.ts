/**
 * What an operator-added AI provider must look like.
 *
 * Client-safe on purpose: the Add provider dialog validates every keystroke
 * against the same schema the server action parses, so a field the server
 * would refuse is marked while it is typed, not after Save. Nothing here reads
 * the store; the rules that need it (a slug or a variable already taken) live
 * in `provider-catalog.ts`.
 */

import { z } from "zod";

/** Hosts an operator-added endpoint may not name: this machine and the
 *  networks it sits in, which a server-side request would otherwise probe.
 *  A first, syntactic gate; every request to the endpoint also goes through
 *  the guarded fetch, which refuses a name that resolves somewhere private. */
export function isPublicHttpsHost(url: string): boolean {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (!host.includes(".") || host.startsWith("[") || /^[\d.]+$/.test(host)) return false;
    return !/(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(host);
}

/** An address of a local network, or of this server: a private or shared
 *  (100.64/10) IPv4, a bare host name, or a name under a local suffix. The
 *  link-local range, where clouds answer with a machine's own credentials, is
 *  never one. Pure. */
function isLocalHost(hostname: string): boolean {
    const host = hostname.toLowerCase();
    if (host === "metadata.google.internal") return false;
    const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
    if (ip) {
        const first = Number(ip[1]);
        const second = Number(ip[2]);
        return (
            first === 10 ||
            first === 127 ||
            (first === 172 && second >= 16 && second <= 31) ||
            (first === 192 && second === 168) ||
            (first === 100 && second >= 64 && second <= 127)
        );
    }
    if (/^[a-z0-9]([a-z0-9_-]*[a-z0-9])?$/.test(host)) return true;
    return /\.(localhost|local|internal|lan|home|arpa)$/.test(host);
}

/** Whether an administrator may add a provider at this address: a public
 *  https one, or a model server on the local network (vLLM, LiteLLM), which
 *  often has no certificate. Only administrators add providers; what a person
 *  types for their own key stays public. */
export function isProviderHost(url: string): boolean {
    if (isPublicHttpsHost(url)) return true;
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (parsed.username || parsed.password) return false;
    return isLocalHost(parsed.hostname);
}

/** The paths a pasted endpoint often ends in that are a call, not the base
 *  every call is made under: `/v1/chat/completions` is pasted for `/v1`. */
const CALL_SUFFIXES = [
    "/chat/completions",
    "/completions",
    "/responses",
    "/messages",
    "/embeddings",
    "/models",
    "/api/tags",
    "/api/chat",
    "/api/generate"
];

/**
 * An endpoint as typed, as the one form it is stored in: trimmed, `https://`
 * when no scheme was typed (`http://` on the local network), no query, fragment or trailing slash, the host
 * lowercased, and a call path (`/chat/completions`, `/models`) cut back to the
 * base it is made under. Anything that does not read as an address comes back
 * trimmed, for the schema to refuse. Shared by the form and the server. Pure.
 */
export function normalizeProviderUrl(raw: string): string {
    const typed = raw.trim();
    if (!typed) return "";
    const schemed = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed);
    let url: URL;
    try {
        url = new URL(schemed ? typed : `https://${typed}`);
        if (!schemed && isLocalHost(url.hostname)) url = new URL(`http://${typed}`);
    } catch {
        return typed;
    }
    let path = url.pathname.replace(/\/+$/, "");
    for (let cut = true; cut;) {
        cut = false;
        for (const suffix of CALL_SUFFIXES)
            if (path.toLowerCase().endsWith(suffix)) {
                path = path.slice(0, -suffix.length).replace(/\/+$/, "");
                cut = true;
            }
    }
    const auth = url.username || url.password ? `${url.username}:${url.password}@` : "";
    return `${url.protocol}//${auth}${url.host.toLowerCase()}${path}`;
}

const providerUrl = z
    .string()
    .max(500)
    .transform(normalizeProviderUrl)
    .refine(isProviderHost, { message: "address" });

/** A slug typed by hand: lowercase words joined by dashes. */
export const CUSTOM_SLUG = /^[a-z0-9][a-z0-9-]{1,47}$/;

/** An optional link: empty is "none", anything else must be a public https one. */
const optionalPublicUrl = z
    .string()
    .trim()
    .max(500)
    .refine((value) => value === "" || isPublicHttpsHost(value), { message: "publicHttps" })
    .transform((value) => (value === "" ? undefined : value))
    .optional();

/** The address a key is checked at: empty, or one a provider may have. */
const optionalProviderUrl = z
    .string()
    .trim()
    .max(500)
    .refine((value) => value === "" || isProviderHost(value), { message: "address" })
    .transform((value) => (value === "" ? undefined : value))
    .optional();

/** What the Add provider form sends. */
export const customProviderSchema = z.object({
    name: z.string().trim().min(2, { message: "name" }).max(60, { message: "name" }),
    /** Empty is the name's own slug. */
    slug: z
        .string()
        .trim()
        .toLowerCase()
        .max(48, { message: "slug" })
        .refine((value) => value === "" || CUSTOM_SLUG.test(value), { message: "slug" })
        .transform((value) => (value === "" ? undefined : value))
        .optional(),
    baseUrl: providerUrl,
    wire: z.enum(["openai", "anthropic"]),
    envVar: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z][A-Z0-9_]{2,62}$/, { message: "envVar" })
        .refine((value) => !/^(POLARIS_|OPENCODE_|PATH$|HOME$|NODE_)/.test(value), {
            message: "envVarReserved"
        }),
    defaultModel: z
        .string()
        .trim()
        .min(1, { message: "model" })
        .max(200, { message: "model" })
        .regex(/^[^\s/][^\s]*$/, { message: "model" }),
    probe: optionalProviderUrl,
    docsUrl: optionalPublicUrl,
    /** "yes" for a server that answers without a key. */
    keyless: z
        .enum(["", "yes"])
        .optional()
        .transform((value) => value === "yes")
});

export type CustomProviderInput = z.input<typeof customProviderSchema>;

/** Why a custom provider was not stored. */
export type CustomProviderRefusal = "taken" | "envTaken" | "invalid";

/** What Find it sends: the address typed and, optionally, a key to look with.
 *  The key is only sent to that address for the look and never stored. */
export const providerDiscoverySchema = z.object({
    baseUrl: providerUrl,
    key: z.string().trim().max(4096).optional()
});

export type ProviderDiscoveryInput = z.input<typeof providerDiscoverySchema>;

/** A display name as a slug: lowercase words joined by dashes. */
export function slugifyProviderName(name: string): string {
    return name
        .normalize("NFKD")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48);
}

/** The Add provider form, every field as typed. */
export type CustomProviderForm = { [K in keyof Required<CustomProviderInput>]: string };

/** A provider's name read off its host: "api.acme.ai" is "Acme". Pure. */
export function nameFromHost(url: string): string {
    let host: string;
    try {
        host = new URL(url).hostname;
    } catch {
        return "";
    }
    const labels = host
        .split(".")
        .filter((label) => !/^(api|www|gateway|llm|inference|router)$/i.test(label));
    const word = labels.length >= 2 ? labels[labels.length - 2]! : (labels[0] ?? "");
    return word ? word.charAt(0).toUpperCase() + word.slice(1) : "";
}

/** The variable a provider's key is read from, from its name. Pure. */
export function envVarFor(name: string): string {
    const stem = slugifyProviderName(name).toUpperCase().replace(/-/g, "_");
    return stem && /^[A-Z]/.test(stem) ? `${stem}_API_KEY` : "";
}

/**
 * The form filled in from what a look found. Fields somebody already typed
 * (a name, a variable, docs) are kept; what the look is authoritative about -
 * the address, the wire, the key check, the first model - is taken from it.
 * Pure.
 */
export function prefillFromDiscovery(
    found: {
        state: string;
        baseUrl?: string;
        wire?: "openai" | "anthropic";
        modelsUrl?: string | null;
        models?: readonly string[];
        auth?: string;
    },
    typedUrl: string,
    current: CustomProviderForm
): CustomProviderForm {
    const name = current.name.trim() || nameFromHost(typedUrl);
    const base = {
        ...current,
        name,
        envVar: current.envVar.trim() || envVarFor(name)
    };
    if (found.state !== "found") return { ...base, baseUrl: current.baseUrl.trim() || typedUrl };
    return {
        ...base,
        baseUrl: found.baseUrl ?? typedUrl,
        wire: found.wire ?? current.wire,
        probe: found.modelsUrl ?? current.probe,
        keyless: found.auth === "none" ? "yes" : "",
        defaultModel: current.defaultModel.trim() || (found.models?.[0] ?? "")
    };
}

/** An empty Add provider form. */
export const EMPTY_PROVIDER_FORM: CustomProviderForm = {
    name: "",
    slug: "",
    baseUrl: "",
    wire: "openai",
    envVar: "",
    defaultModel: "",
    probe: "",
    docsUrl: "",
    keyless: ""
};

/** The refusals the form words by name; anything else is "invalid". */
export type ProviderFormError =
    "taken" | "invalid" | "name" | "slug" | "address" | "publicHttps" | "envVar" | "envVarReserved" | "model";

const FORM_CODES = new Set(["name", "slug", "address", "publicHttps", "envVar", "envVarReserved", "model"]);

/** Each field's refusal, as the code the form words it by. Pure. */
export function providerFormErrors(
    form: CustomProviderForm
): Partial<Record<keyof CustomProviderForm, ProviderFormError>> {
    const parsed = customProviderSchema.safeParse(form);
    if (parsed.success) return {};
    const errors: Partial<Record<keyof CustomProviderForm, ProviderFormError>> = {};
    for (const issue of parsed.error.issues) {
        const field = issue.path[0] as keyof CustomProviderForm | undefined;
        if (!field || errors[field]) continue;
        errors[field] = FORM_CODES.has(issue.message)
            ? (issue.message as ProviderFormError)
            : "invalid";
    }
    return errors;
}
