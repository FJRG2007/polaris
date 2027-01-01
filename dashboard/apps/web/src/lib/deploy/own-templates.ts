/**
 * Sets of services somebody saved to create again: a Compose file, or where one
 * is in a repository. They stand on the shelf of the project they were saved
 * from - a person's own, or an organization's - and everybody who can add
 * services to a project there can use them.
 *
 * The file is kept encrypted: people do write passwords in them.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import type { ProjectAccess } from "@/lib/deploy-project-access";
import { stackSourceSchema, type StackSource } from "@/lib/deploy/stack-source";

export const OWN_TEMPLATES_MOST = 200;

export type OwnTemplateProblem = "taken" | "tooMany" | "missing" | "notYours";

export class OwnTemplateError extends Error {
    constructor(readonly reason: OwnTemplateProblem) {
        super(`template: ${reason}`);
    }
}

export interface OwnTemplate {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    /** Whether the reader may replace or delete it. */
    readonly mine: boolean;
}

type Shelf = Pick<ProjectAccess, "ownerId" | "orgId" | "isOwner">;

const on = (shelf: Shelf) =>
    shelf.orgId === null ? { ownerId: shelf.ownerId, orgId: null } : { orgId: shelf.orgId };

const changes = (shelf: Shelf, userId: string, createdById: string | null) =>
    shelf.isOwner || createdById === userId;

export async function listOwnTemplates(shelf: Shelf, userId: string): Promise<OwnTemplate[]> {
    const rows = await prisma.deployTemplate.findMany({
        where: on(shelf),
        orderBy: { name: "asc" },
        take: OWN_TEMPLATES_MOST,
        select: { id: true, name: true, description: true, createdById: true }
    });
    return rows.map(({ createdById, ...row }) => ({
        ...row,
        mine: changes(shelf, userId, createdById)
    }));
}

/** Its file, or where it is. */
export async function ownTemplateSource(shelf: Shelf, id: string): Promise<StackSource> {
    const row = await prisma.deployTemplate.findFirst({
        where: { id, ...on(shelf) },
        select: { source: true, sourceNonce: true, sourceKeyId: true }
    });
    if (!row) throw new OwnTemplateError("missing");
    const text = decryptSecret(
        {
            ciphertext: Buffer.from(row.source),
            nonce: Buffer.from(row.sourceNonce),
            keyId: row.sourceKeyId
        },
        loadEnv().POLARIS_MASTER_KEY
    );
    return stackSourceSchema.parse(JSON.parse(text));
}

/** Save one. The same name again replaces what it had, for whoever may. */
export async function saveOwnTemplate(
    shelf: Shelf,
    userId: string,
    input: { name: string; description: string; source: StackSource }
): Promise<{ id: string; replaced: boolean }> {
    const sealed = encryptSecret(JSON.stringify(input.source), loadEnv().POLARIS_MASTER_KEY);
    const source = {
        source: sealed.ciphertext,
        sourceNonce: sealed.nonce,
        sourceKeyId: sealed.keyId
    };
    const before = await prisma.deployTemplate.findFirst({
        where: { ...on(shelf), name: { equals: input.name, mode: "insensitive" } },
        select: { id: true, createdById: true }
    });
    if (before) {
        if (!changes(shelf, userId, before.createdById)) throw new OwnTemplateError("taken");
        await prisma.deployTemplate.update({
            where: { id: before.id },
            data: { name: input.name, description: input.description, ...source }
        });
        return { id: before.id, replaced: true };
    }
    if ((await prisma.deployTemplate.count({ where: on(shelf) })) >= OWN_TEMPLATES_MOST)
        throw new OwnTemplateError("tooMany");
    const { id } = await prisma.deployTemplate.create({
        data: {
            ownerId: shelf.ownerId,
            orgId: shelf.orgId,
            name: input.name,
            description: input.description,
            ...source,
            createdById: userId
        },
        select: { id: true }
    });
    return { id, replaced: false };
}

export async function deleteOwnTemplate(shelf: Shelf, userId: string, id: string): Promise<void> {
    const row = await prisma.deployTemplate.findFirst({
        where: { id, ...on(shelf) },
        select: { createdById: true }
    });
    if (!row) throw new OwnTemplateError("missing");
    if (!changes(shelf, userId, row.createdById)) throw new OwnTemplateError("notYours");
    await prisma.deployTemplate.deleteMany({ where: { id } });
}
