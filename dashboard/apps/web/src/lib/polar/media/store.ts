/**
 * The rows behind everything Polar made: one per version of a picture or video,
 * the file itself a `PolarAttachment` like any other chat file.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type { MediaKind } from "@/lib/polar/media/catalog";

export type MediaStatus = "running" | "done" | "failed" | "cancelled";
export type MediaOperation = "generate" | "edit" | "upload";

export interface MediaRow {
    id: string;
    userId: string;
    rootId: string;
    parentId: string | null;
    head: boolean;
    inChat: boolean;
    threadId: string | null;
    attachmentId: string | null;
    kind: MediaKind;
    operation: MediaOperation;
    status: MediaStatus;
    provider: string;
    model: string;
    prompt: string;
    aspect: string | null;
    seconds: number | null;
    progress: number | null;
    failure: string | null;
    providerJobId: string | null;
    costUsd: number | null;
    createdAt: Date;
    updatedAt: Date;
}

export interface MediaSettingsRow {
    imageModel: string | null;
    editModel: string | null;
    videoModel: string | null;
}

interface MediaTable {
    create(args: { data: Partial<MediaRow> }): Promise<MediaRow>;
    findFirst(args: object): Promise<MediaRow | null>;
    findMany(args: object): Promise<MediaRow[]>;
    count(args: object): Promise<number>;
    updateMany(args: { where: object; data: Partial<MediaRow> }): Promise<{ count: number }>;
    deleteMany(args: { where: object }): Promise<{ count: number }>;
}

interface SettingsTable {
    findUnique(args: object): Promise<MediaSettingsRow | null>;
    upsert(args: object): Promise<MediaSettingsRow>;
}

/** The generated client learns these two tables at build (`prisma generate`);
 *  typed here so nothing depends on when that last ran. */
const tables = prisma as unknown as { polarMedia: MediaTable; polarMediaSetting: SettingsTable };

export const mediaRows = (): MediaTable => tables.polarMedia;
export const mediaSettingRows = (): SettingsTable => tables.polarMediaSetting;
