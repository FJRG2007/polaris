/**
 * Application environment variables. Stored per application (scopeType
 * "application"); secret values are envelope-encrypted at rest with the master
 * key, plain values kept as-is. The deploy pipeline merges these into the
 * container env (see mergedEnv in deploy-service). Owner-checked via the app's
 * project.
 */

import * as restorePoints from "@/lib/restore-points/service";
import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import { ENV_VALUE_MAX, envValueMessage, hasControlCharacter } from "@polaris/core";
import { formatGenerator, generateValue, parseGenerator } from "./deploy/variable-generator";

export interface EnvVarView {
    id: string;
    key: string;
    isSecret: boolean;
    /** Plain value for non-secrets; null for secrets (never returned to the client). */
    value: string | null;
    /** Write-only: replaced, never read back. */
    sealed: boolean;
    /** A sealed variable copied here without its value, waiting for one. */
    needsValue: boolean;
    /** The `${{ secret(...) }}` its value was drawn from, if any. */
    generator: string | null;
}

/** A service, an environment's shared variables, or a variable group
 *  (lib/deploy/variable-groups) - which may span projects. */
export type EnvScope = "application" | "environment" | "group";

const SCOPES: readonly string[] = ["application", "environment", "group"] satisfies EnvScope[];

/**
 * A variable as a listing that must never carry its value shows it: the name,
 * whether it is secret, and when it last changed. Nothing derived from the
 * value either - no hash, no length - since either narrows a guess.
 */
export interface EnvVarName {
    id: string;
    key: string;
    isSecret: boolean;
    updatedAt: Date;
}

/** Confirm the owner owns the app, environment or group the scope points at. */
async function assertOwnsScope(scope: EnvScope, scopeId: string, ownerId: string): Promise<void> {
    if (scope === "group") {
        const group = await prisma.variableGroup.findFirst({
            where: { id: scopeId, ownerId },
            select: { id: true }
        });
        if (!group) throw new Error("Variable group not found");
        return;
    }
    if (scope === "environment") {
        const env = await prisma.environment.findFirst({
            where: { id: scopeId, project: { ownerId } },
            select: { id: true }
        });
        if (!env) throw new Error("Environment not found");
        return;
    }
    const app = await prisma.application.findFirst({
        where: { id: scopeId, environment: { project: { ownerId } } },
        select: { id: true }
    });
    if (!app) throw new Error("Application not found");
}

/**
 * Which scope one variable belongs to, so a caller holding only its id can
 * resolve who is allowed to touch it before it does. Null when the row is gone
 * or names a scope this module does not own.
 *
 * The key comes back too, for the audit entry the caller writes: a reveal or a
 * removal recorded without the name of what was revealed or removed says only
 * that something happened.
 */
export async function envVarScope(
    id: string
): Promise<{ scope: EnvScope; scopeId: string; key: string } | null> {
    const row = await prisma.envVar.findUnique({
        where: { id },
        select: { scopeId: true, scopeType: true, key: true }
    });
    if (!row || !SCOPES.includes(row.scopeType)) return null;
    return { scope: row.scopeType as EnvScope, scopeId: row.scopeId, key: row.key };
}

/** List a scope's variables (secret values masked). Application scope is a service;
 *  environment scope is shared by every service in that environment. */
export async function listEnvVars(
    scope: EnvScope,
    scopeId: string,
    ownerId: string
): Promise<EnvVarView[]> {
    await assertOwnsScope(scope, scopeId, ownerId);
    const rows = await prisma.envVar.findMany({
        where: { scopeType: scope, scopeId },
        orderBy: { key: "asc" }
    });
    return rows.map((row) => ({
        id: row.id,
        key: row.key,
        isSecret: row.isSecret,
        value: row.isSecret ? null : row.value,
        sealed: row.sealed,
        needsValue: row.sealed && !row.encryptedValue,
        generator: row.generator
    }));
}

/**
 * A scope's variables by name only. The value columns are never selected, so
 * no later change to the mapping can put one in the answer by accident.
 */
export async function listEnvVarNames(
    scope: EnvScope,
    scopeId: string,
    ownerId: string
): Promise<EnvVarName[]> {
    await assertOwnsScope(scope, scopeId, ownerId);
    return prisma.envVar.findMany({
        where: { scopeType: scope, scopeId },
        orderBy: { key: "asc" },
        select: { id: true, key: true, isSecret: true, updatedAt: true }
    });
}

/** The id of the variable a scope holds under `key`, or null. */
export async function envVarIdByKey(
    scope: EnvScope,
    scopeId: string,
    key: string
): Promise<string | null> {
    const row = await prisma.envVar.findFirst({
        where: { scopeType: scope, scopeId, key },
        select: { id: true }
    });
    return row?.id ?? null;
}

/** Thrown when a sealed variable's value is asked for: it is never read back. */
export class SealedVariableError extends Error {
    constructor(key: string) {
        super(`${key} is sealed: its value can be replaced but not read.`);
        this.name = "SealedVariableError";
    }
}

/** Reveal a single variable's value, decrypting a secret on demand (owner-gated).
 *  Used by the eye toggle so a secret is only sent to the client when asked for.
 *  A sealed variable is refused here - and so in every place that hands a value
 *  over, the API and the raw editor included; only `sealedValue` opens one, for
 *  the server's own moves of it. */
export async function revealEnvVar(id: string, ownerId: string): Promise<string | null> {
    const row = await prisma.envVar.findUnique({ where: { id } });
    if (!row || !SCOPES.includes(row.scopeType)) return null;
    if (row.sealed) throw new SealedVariableError(row.key);
    return openValue(row, ownerId);
}

/**
 * A variable's value whether or not it is sealed. Only for moving a value from
 * one stored place to another on the server (promoting it to a shared one), or
 * for asking its issuer whether it still works -
 * never for an answer that reaches a browser or an API client.
 */
export async function sealedValue(id: string, ownerId: string): Promise<string | null> {
    const row = await prisma.envVar.findUnique({ where: { id } });
    if (!row || !SCOPES.includes(row.scopeType)) return null;
    return openValue(row, ownerId);
}

async function openValue(
    row: {
        scopeType: string;
        scopeId: string;
        isSecret: boolean;
        value: string | null;
        encryptedValue: Uint8Array | null;
        valueNonce: Uint8Array | null;
        valueKeyId: string | null;
    },
    ownerId: string
): Promise<string | null> {
    await assertOwnsScope(row.scopeType as EnvScope, row.scopeId, ownerId);
    if (!row.isSecret) return row.value;
    if (!row.encryptedValue || !row.valueNonce || !row.valueKeyId) return null;
    return decryptSecret(
        {
            ciphertext: Buffer.from(row.encryptedValue),
            nonce: Buffer.from(row.valueNonce),
            keyId: row.valueKeyId
        },
        loadEnv().POLARIS_MASTER_KEY
    );
}

const VALID_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The columns a value is stored in: sealed when secret, as text when not. */
function storedValue(
    value: string,
    isSecret: boolean
): {
    isSecret: boolean;
    value: string | null;
    encryptedValue: Buffer | null;
    valueNonce: Buffer | null;
    valueKeyId: string | null;
} {
    if (!isSecret) {
        return { isSecret: false, value, encryptedValue: null, valueNonce: null, valueKeyId: null };
    }
    const blob = encryptSecret(value, loadEnv().POLARIS_MASTER_KEY);
    return {
        isSecret: true,
        value: null,
        encryptedValue: blob.ciphertext,
        valueNonce: blob.nonce,
        valueKeyId: blob.keyId
    };
}

/**
 * Create or replace a variable by key. A secret value is encrypted at rest.
 *
 * A value written as a generator (`${{ secret(32) }}`) is kept as the
 * generator and stored as a value drawn from it. Replacing a sealed variable
 * keeps it sealed, and so secret: sealing is for good.
 */
export async function setEnvVar(
    scope: EnvScope,
    scopeId: string,
    ownerId: string,
    input: { key: string; value: string; isSecret: boolean },
    /** False when the caller already kept a restore point for the whole batch. */
    snapshot = true
): Promise<{ created: boolean }> {
    await assertOwnsScope(scope, scopeId, ownerId);
    if (snapshot) await restorePoints.capture("env", restorePoints.restoreKeys.env(scope, scopeId));
    const key = input.key.trim();
    if (!VALID_KEY.test(key))
        throw new Error("Key must be letters, digits and underscores, not starting with a digit");
    if (hasControlCharacter(input.value)) throw new Error(envValueMessage(key));
    if (input.value.length > ENV_VALUE_MAX)
        throw new Error(`${key} is longer than ${ENV_VALUE_MAX / 1024} KB.`);

    const existing = await prisma.envVar.findFirst({
        where: { scopeType: scope, scopeId, key },
        select: { id: true, sealed: true }
    });

    const spec = parseGenerator(input.value);
    const data = {
        ...storedValue(
            spec ? generateValue(spec) : input.value,
            input.isSecret || Boolean(existing?.sealed)
        ),
        generator: spec ? formatGenerator(spec) : null
    };

    if (existing) {
        await prisma.envVar.update({ where: { id: existing.id }, data });
    } else {
        await prisma.envVar.create({ data: { scopeType: scope, scopeId, key, ...data } });
    }
    return { created: !existing };
}

/**
 * Move a service's variable to its environment's shared variables and point
 * the service's at it, in one transaction: either both are written or neither.
 * False when the environment already shares a variable by that name, including
 * one created by somebody else in the same moment.
 */
export async function promoteEnvVar(input: {
    serviceId: string;
    serviceOwnerId: string;
    environmentId: string;
    environmentOwnerId: string;
    key: string;
    value: string;
    isSecret: boolean;
    sealed: boolean;
    generator: string | null;
}): Promise<boolean> {
    await assertOwnsScope("application", input.serviceId, input.serviceOwnerId);
    await assertOwnsScope("environment", input.environmentId, input.environmentOwnerId);
    await restorePoints.capture(
        "env",
        restorePoints.restoreKeys.env("environment", input.environmentId)
    );
    await restorePoints.capture(
        "env",
        restorePoints.restoreKeys.env("application", input.serviceId)
    );
    // A sealed variable stays sealed where it moves to, generator and all.
    const shared = {
        ...storedValue(input.value, input.isSecret || input.sealed),
        sealed: input.sealed,
        generator: input.generator
    };
    const reference = storedValue(`\${{shared.${input.key}}}`, false);
    try {
        return await prisma.$transaction(async (tx) => {
            const taken = await tx.envVar.findFirst({
                where: { scopeType: "environment", scopeId: input.environmentId, key: input.key },
                select: { id: true }
            });
            if (taken) return false;
            await tx.envVar.create({
                data: {
                    scopeType: "environment",
                    scopeId: input.environmentId,
                    key: input.key,
                    ...shared
                }
            });
            const moved = await tx.envVar.updateMany({
                where: { scopeType: "application", scopeId: input.serviceId, key: input.key },
                data: { ...reference, sealed: false, generator: null }
            });
            if (moved.count === 0) throw new Error("That variable no longer exists");
            return true;
        });
    } catch (caught) {
        if ((caught as { code?: string }).code === "P2002") return false;
        throw caught;
    }
}

/**
 * Seal a variable for good: it becomes a secret where it stands (a plain value
 * is encrypted without leaving the server) and is never read back again. Its
 * value is still injected and still answers references. False when it already
 * was sealed.
 */
export async function sealEnvVar(id: string, ownerId: string): Promise<boolean> {
    const row = await prisma.envVar.findUnique({ where: { id } });
    if (!row || !SCOPES.includes(row.scopeType)) {
        throw new Error("That variable no longer exists");
    }
    await assertOwnsScope(row.scopeType as EnvScope, row.scopeId, ownerId);
    if (row.sealed) return false;
    await restorePoints.capture(
        "env",
        restorePoints.restoreKeys.env(row.scopeType as EnvScope, row.scopeId)
    );
    const data = row.isSecret ? {} : storedValue(row.value ?? "", true);
    await prisma.envVar.update({ where: { id }, data: { ...data, sealed: true } });
    return true;
}

/**
 * Give a variable a generator, or take it away (null). With `regenerate` the
 * value is replaced by one drawn from it now; without, the value stays as it
 * is and only environments made from here on draw their own.
 */
export async function setEnvVarGenerator(
    id: string,
    ownerId: string,
    generator: string | null,
    regenerate: boolean
): Promise<void> {
    const row = await prisma.envVar.findUnique({ where: { id } });
    if (!row || !SCOPES.includes(row.scopeType)) {
        throw new Error("That variable no longer exists");
    }
    await assertOwnsScope(row.scopeType as EnvScope, row.scopeId, ownerId);
    const spec = generator === null ? null : parseGenerator(generator);
    if (generator !== null && !spec) throw new Error("That generator cannot be read");
    await restorePoints.capture(
        "env",
        restorePoints.restoreKeys.env(row.scopeType as EnvScope, row.scopeId)
    );
    const fresh =
        spec && regenerate ? storedValue(generateValue(spec), row.isSecret || row.sealed) : {};
    await prisma.envVar.update({
        where: { id },
        data: { ...fresh, generator: spec ? formatGenerator(spec) : null }
    });
}

/** Moved to a pure module so the browser can stage a paste; kept here for callers. */
export { parseDotEnv } from "./deploy/dotenv";

/**
 * Mark a variable secret or plain without its value leaving the server: a
 * plain value is sealed where it stands, a secret is opened and stored as text.
 * Nothing to do when it already is what was asked.
 */
export async function setEnvVarSecrecy(
    id: string,
    ownerId: string,
    isSecret: boolean
): Promise<void> {
    const row = await prisma.envVar.findUnique({ where: { id } });
    if (!row || !SCOPES.includes(row.scopeType)) {
        throw new Error("That variable no longer exists");
    }
    await assertOwnsScope(row.scopeType as EnvScope, row.scopeId, ownerId);
    if (row.isSecret === isSecret) return;
    if (row.sealed) throw new SealedVariableError(row.key);
    const value = row.isSecret ? await revealEnvVar(id, ownerId) : row.value;
    await setEnvVar(row.scopeType as EnvScope, row.scopeId, ownerId, {
        key: row.key,
        value: value ?? "",
        isSecret
    });
}

/** Set many variables at once (used by the .env paste import). */
export async function setEnvVars(
    scope: EnvScope,
    scopeId: string,
    ownerId: string,
    vars: Array<{ key: string; value: string; isSecret: boolean }>
): Promise<number> {
    await assertOwnsScope(scope, scopeId, ownerId);
    await restorePoints.capture("env", restorePoints.restoreKeys.env(scope, scopeId));
    let saved = 0;
    for (const item of vars) {
        try {
            await setEnvVar(scope, scopeId, ownerId, item, false);
            saved += 1;
        } catch {
            // Skip an invalid key; import the rest.
        }
    }
    return saved;
}

/** Delete a variable the owner owns; returns its scope so the caller can redeploy. */
export async function deleteEnvVar(
    id: string,
    ownerId: string
): Promise<{ scope: EnvScope; scopeId: string } | null> {
    const row = await prisma.envVar.findUnique({
        where: { id },
        select: { scopeId: true, scopeType: true }
    });
    if (!row || !SCOPES.includes(row.scopeType)) return null;
    await assertOwnsScope(row.scopeType as EnvScope, row.scopeId, ownerId);
    await restorePoints.capture(
        "env",
        restorePoints.restoreKeys.env(row.scopeType as EnvScope, row.scopeId)
    );
    await prisma.envVar.delete({ where: { id } });
    return { scope: row.scopeType as EnvScope, scopeId: row.scopeId };
}
