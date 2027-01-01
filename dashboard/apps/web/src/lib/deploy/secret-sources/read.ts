/**
 * Reading every value out of a secret manager, each over its own HTTP API:
 *
 * - Doppler: https://docs.doppler.com/reference/secrets-download
 * - Infisical: https://infisical.com/docs/api-reference/endpoints/secrets/list
 * - Vault: https://developer.hashicorp.com/vault/api-docs/secret/kv/kv-v2 (and kv-v1),
 *   https://developer.hashicorp.com/vault/api-docs/auth/approle
 * - 1Password Connect: https://www.1password.dev/connect/api-reference/
 * - AWS: https://docs.aws.amazon.com/secretsmanager/latest/apireference/API_GetSecretValue.html
 *
 * Addresses somebody typed are checked like any other: only an administrator may name
 * one on the network Polaris is on. Nothing an answer says is repeated on a screen,
 * since an error can carry part of what was sent.
 *
 * Server-only.
 */

import { z } from "zod";
import { awsHost, signAwsRequest } from "@/lib/integrations/aws-sign";
import { configuredRequest, readCapped, RefusedAddressError } from "@/lib/safe-fetch";
import type { SecretSourceKind, SourceField, SourceProblem, SourceValues } from "./form";

const TIMEOUT_MS = 10_000;
const ANSWER_MOST = 4 * 1024 * 1024;

export class SecretSourceError extends Error {
    constructor(readonly problem: SourceProblem) {
        super(`secret source: ${problem}`);
        this.name = "SecretSourceError";
    }
}

/** A value as a variable holds it, or null for one that has none. */
function asText(value: unknown): string | null {
    if (value === null || value === undefined) return null;
    if (typeof value === "string") return value;
    return typeof value === "object" ? JSON.stringify(value) : String(value);
}

type Pairs = [string, string][];

function pairs(values: Record<string, unknown>): Pairs {
    return Object.entries(values).flatMap(([name, value]) => {
        const text = asText(value);
        return text === null ? [] : [[name, text] as [string, string]];
    });
}

const plainObject = z.record(z.string(), z.unknown());

interface Ask {
    readonly allowPrivate: boolean;
}

async function ask<T>(
    address: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    init: { method?: string; headers?: Record<string, string>; body?: string },
    { allowPrivate }: Ask
): Promise<T> {
    let answer: Response;
    try {
        answer = await configuredRequest(
            address,
            {
                method: init.method ?? "GET",
                headers: { accept: "application/json", ...init.headers },
                ...(init.body ? { body: init.body } : {}),
                timeoutMs: TIMEOUT_MS
            },
            { allowPrivate }
        );
    } catch (error) {
        throw new SecretSourceError(error instanceof RefusedAddressError ? "private" : "unreachable");
    }
    const bytes = await readCapped(answer as never, ANSWER_MOST).catch(() => null);
    if (answer.status === 401 || answer.status === 403) throw new SecretSourceError("denied");
    if (answer.status === 404) throw new SecretSourceError("missing");
    if (answer.status >= 500 || answer.status === 429) throw new SecretSourceError("unreachable");
    let body: unknown = null;
    try {
        body = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null;
    } catch {
        throw new SecretSourceError("failed");
    }
    if (!answer.ok) throw new SecretSourceError(refusalOf(body));
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new SecretSourceError("failed");
    return parsed.data;
}

/** AWS answers a missing secret and a wrong key alike with a 400 that names which; a
 *  sign-in elsewhere that is refused is a 400 too. */
function refusalOf(body: unknown): SourceProblem {
    const type = z.object({ __type: z.string() }).safeParse(body);
    if (!type.success) return "denied";
    if (/ResourceNotFound/.test(type.data.__type)) return "missing";
    return /AccessDenied|UnrecognizedClient|InvalidSignature|ExpiredToken|IncompleteSignature|MissingAuthentication/.test(
        type.data.__type
    )
        ? "denied"
        : "failed";
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const segments = (path: string) => path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
const sending = (body: unknown) => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
});

type Reader = (of: (field: SourceField) => string, how: Ask) => Promise<Pairs>;

const doppler: Reader = async (of) => {
    const all = await ask(
        "https://api.doppler.com/v3/configs/config/secrets/download?format=json",
        plainObject,
        { headers: bearer(of("secret")) },
        { allowPrivate: false }
    );
    // Its own three, which say where the values were kept.
    return pairs(all).filter(([name]) => !/^DOPPLER_(PROJECT|CONFIG|ENVIRONMENT)$/.test(name));
};

const infisicalSecrets = z.array(z.object({
        secretKey: z.string(),
        secretValue: z.string(),
        secretValueHidden: z.boolean().optional()
    }));

const infisical: Reader = async (of, how) => {
    const { accessToken } = await ask(
        `${of("address")}/api/v1/auth/universal-auth/login`,
        z.object({ accessToken: z.string().min(1) }),
        sending({ clientId: of("clientId"), clientSecret: of("secret") }),
        how
    );
    const query = new URLSearchParams({
        projectId: of("project"),
        environment: of("environment"),
        secretPath: `/${of("path")}`
    });
    const found = await ask(
        `${of("address")}/api/v4/secrets?${query}`,
        z.object({
            secrets: infisicalSecrets,
            imports: z.array(z.object({ secrets: infisicalSecrets })).optional()
        }),
        { headers: bearer(accessToken) },
        how
    );
    // The folder's own win over what it imports, and a later import over an earlier one.
    const all = [...(found.imports ?? []).flatMap((one) => one.secrets), ...found.secrets];
    // May list them but not read them: what stands in for a value is not one.
    if (all.some((one) => one.secretValueHidden)) throw new SecretSourceError("denied");
    return all.map((one) => [one.secretKey, one.secretValue]);
};

const vault: Reader = async (of, how) => {
    const base = `${of("address")}/v1`;
    const space: Record<string, string> = of("namespace")
        ? { "x-vault-namespace": of("namespace") }
        : {};
    let token = of("secret");
    if (of("clientId")) {
        const login = sending({ role_id: of("clientId"), secret_id: of("secret") });
        const { auth } = await ask(
            `${base}/auth/approle/login`,
            z.object({ auth: z.object({ client_token: z.string().min(1) }) }),
            { ...login, headers: { ...login.headers, ...space } },
            how
        );
        token = auth.client_token;
    }
    const headers = { "x-vault-token": token, ...space };
    const mount = segments(of("mount"));
    const path = segments(of("path"));
    try {
        const second = await ask(
            `${base}/${mount}/data/${path}`,
            z.object({ data: z.object({ data: plainObject.nullable() }) }),
            { headers },
            how
        );
        return pairs(second.data.data ?? {});
    } catch (error) {
        // The engine's first version keeps its values one level up, and a policy written
        // for it does not cover the second one's address.
        if (!(error instanceof SecretSourceError) || !["missing", "denied"].includes(error.problem)) throw error;
        const first = await ask(`${base}/${mount}/${path}`, z.object({ data: plainObject }), { headers }, how).catch(
            () => null
        );
        if (!first) throw error;
        return pairs(first.data);
    }
};

/** A name in the filter 1Password reads, where a quote would end it. */
const filterBy = (field: string, name: string) =>
    encodeURIComponent(`${field} eq "${name.replace(/["\\]/g, "\\$&")}"`);

const onepassword: Reader = async (of, how) => {
    const base = `${of("address")}/v1/vaults`;
    const headers = bearer(of("secret"));
    const listed = z.array(z.object({ id: z.string() }));
    const [holder] = await ask(`${base}?filter=${filterBy("name", of("vaultName"))}`, listed, { headers }, how);
    if (!holder) throw new SecretSourceError("missing");
    const items = `${base}/${encodeURIComponent(holder.id)}/items`;
    const [item] = await ask(`${items}?filter=${filterBy("title", of("item"))}`, listed, { headers }, how);
    if (!item) throw new SecretSourceError("missing");
    const { fields } = await ask(
        `${items}/${encodeURIComponent(item.id)}`,
        z.object({
            fields: z
                .array(z.object({ label: z.string().optional(), value: z.string().optional(), purpose: z.string().optional() }))
                .optional()
        }),
        { headers },
        how
    );
    return (fields ?? []).flatMap((field) =>
        field.label && field.value && field.purpose !== "NOTES" ? [[field.label, field.value] as [string, string]] : []
    );
};

const aws: Reader = async (of) => {
    const region = of("region");
    const service = "secretsmanager";
    const signed = signAwsRequest({
        credentials: { accessKeyId: of("clientId"), secretAccessKey: of("secret"), region },
        service,
        host: awsHost(service, region),
        target: "secretsmanager.GetSecretValue",
        contentType: "application/x-amz-json-1.1",
        body: JSON.stringify({ SecretId: of("item") })
    });
    const { host: _host, ...headers } = signed.headers as Record<string, string>;
    const { Name, SecretString } = await ask(
        signed.url,
        z.object({ Name: z.string(), SecretString: z.string() }),
        { method: "POST", headers, body: signed.body },
        { allowPrivate: false }
    );
    let kept: unknown = null;
    try {
        kept = JSON.parse(SecretString);
    } catch {
        // One value and no name: it goes by the secret's own.
    }
    const several = plainObject.safeParse(kept);
    if (several.success) return pairs(several.data);
    return [[Name.split("/").at(-1) ?? Name, SecretString]];
};

const READERS: Record<SecretSourceKind, Reader> = { doppler, infisical, vault, onepassword, aws };

/** Every value the source holds. Throws a `SecretSourceError` when it cannot be read. */
export async function readSource(kind: SecretSourceKind, values: SourceValues, how: Ask): Promise<Pairs> {
    return READERS[kind]((field) => values[field] ?? "", how);
}
