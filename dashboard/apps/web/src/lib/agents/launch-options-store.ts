/**
 * Where a person's launch options are kept (`AgentLaunchOption`). Every value
 * is sealed with the master key, secret or not: which ones are secret only
 * decides what a screen may read back. Every query names its owner.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import * as options from "./launch-options";
import { decryptCredentials, encryptCredentials } from "@polaris/storage";

interface Sealed {
    readonly cli: string;
    readonly args: string;
    readonly secretNames: readonly string[];
    readonly encryptedValues: Uint8Array;
    readonly valuesNonce: Uint8Array;
    readonly valuesKeyId: string;
}

const SEALED = {
    cli: true,
    args: true,
    secretNames: true,
    encryptedValues: true,
    valuesNonce: true,
    valuesKeyId: true
} as const;

function open(row: Sealed): Record<string, string> {
    return decryptCredentials<Record<string, string>>(
        {
            ciphertext: Buffer.from(row.encryptedValues),
            nonce: Buffer.from(row.valuesNonce),
            keyId: row.valuesKeyId
        },
        loadEnv().POLARIS_MASTER_KEY
    );
}

function toView(row: Sealed): options.LaunchOptionsView {
    let values: Record<string, string> = {};
    try {
        values = open(row);
    } catch (error) {
        console.error(`polaris: the launch variables of ${row.cli} could not be read:`, error);
    }
    const secret = new Set(row.secretNames);
    return {
        cli: row.cli,
        args: row.args,
        variables: Object.entries(values).map(([name, value]) => ({
            name,
            value: secret.has(name) ? null : value,
            secret: secret.has(name)
        }))
    };
}

export async function launchOptionsOf(userId: string): Promise<options.LaunchOptionsView[]> {
    const rows = await prisma.agentLaunchOption.findMany({
        where: { userId },
        select: SEALED,
        orderBy: { cli: "asc" },
        take: 50
    });
    return rows.map(toView);
}

/** Saves one tool's options; none at all removes the row. Null when a secret
 *  was to be kept and there is no saved value to keep. */
export async function saveLaunchOptions(
    userId: string,
    input: options.LaunchOptionsInput
): Promise<options.LaunchOptionsView | null> {
    const where = { userId_cli: { userId, cli: input.cli } };
    if (!input.args && input.variables.length === 0) {
        await prisma.agentLaunchOption.deleteMany({ where: { userId, cli: input.cli } });
        return { cli: input.cli, args: "", variables: [] };
    }
    const saved = await prisma.agentLaunchOption.findUnique({ where, select: SEALED });
    const before = saved ? open(saved) : {};
    const values: Record<string, string> = {};
    for (const variable of input.variables) {
        const value = variable.value ?? before[variable.name];
        if (value === undefined) return null;
        values[variable.name] = value;
    }
    const blob = encryptCredentials(values, loadEnv().POLARIS_MASTER_KEY);
    const data = {
        args: input.args,
        secretNames: input.variables.filter((one) => one.secret).map((one) => one.name),
        encryptedValues: new Uint8Array(blob.ciphertext),
        valuesNonce: new Uint8Array(blob.nonce),
        valuesKeyId: blob.keyId
    };
    const row = await prisma.agentLaunchOption.upsert({
        where,
        create: { userId, cli: input.cli, ...data },
        update: data,
        select: SEALED
    });
    return toView(row);
}

/** What a session of this owner and tool starts with. Throws when the saved
 *  values cannot be opened: a session must not start without them unsaid. */
export async function launchOptionsForBoot(
    userId: string | null,
    cli: string
): Promise<{ args: string; variables: Record<string, string> }> {
    const row = userId
        ? await prisma.agentLaunchOption.findUnique({
              where: { userId_cli: { userId, cli } },
              select: SEALED
          })
        : null;
    if (!row) return { args: "", variables: {} };
    const variables = Object.fromEntries(
        Object.entries(open(row)).filter(
            ([name]) => options.launchVariableSchema.shape.name.safeParse(name).success
        )
    );
    // Held to the rule again: what was saved under an older one is left off.
    const args = options.argumentsProblem(row.args)
        ? ""
        : options.splitArguments(row.args).join(" ");
    return { args, variables };
}
