/**
 * Each person's inference presets for local models - LM Studio's presets: the
 * sampling settings and a system prompt, saved under a name and chosen per
 * model. A model with no preset chosen answers with its own defaults (what an
 * administrator set on it). Every query names its owner.
 *
 * Server-only.
 */

import { prisma, type Prisma } from "@polaris/db";
import * as params from "./params";

/** The most presets one person keeps. */
export const PRESETS_MAX = 50;
/** The most models one person picks a preset for. */
export const PICKS_MAX = 500;

export interface PresetView {
    readonly id: string;
    readonly name: string;
    readonly inference: params.InferenceParams;
    readonly systemPrompt: string;
    /** The `provider/model` keys it is chosen for. */
    readonly models: readonly string[];
}

export type PresetRefusal = "invalid" | "exists" | "missing" | "limit";

const MODEL_KEY = /^[a-z0-9][a-z0-9-]{0,40}\/.{1,300}$/;

/** Whether `value` is a picker's `provider/model` key. Pure. */
export function isModelKey(value: unknown): value is string {
    return typeof value === "string" && MODEL_KEY.test(value) && !/[\u0000-\u001f]/.test(value);
}

export async function listPresets(ownerId: string): Promise<PresetView[]> {
    const rows = await prisma.polarModelPreset.findMany({
        where: { ownerId },
        orderBy: { name: "asc" },
        take: PRESETS_MAX,
        select: { id: true, name: true, inference: true, systemPrompt: true, picks: { where: { ownerId }, select: { modelKey: true }, take: PICKS_MAX } }
    });
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        inference: params.readInference(row.inference),
        systemPrompt: row.systemPrompt,
        models: row.picks.map((pick) => pick.modelKey)
    }));
}

function isUnique(error: unknown): boolean {
    return (error as { code?: unknown } | null)?.code === "P2002";
}

/** Create a preset, or replace one of the owner's by id. */
export async function savePreset(ownerId: string, input: unknown, id?: string): Promise<{ id: string } | PresetRefusal> {
    const parsed = params.presetSchema.safeParse(input);
    if (!parsed.success) return "invalid";
    const data = { name: parsed.data.name, inference: parsed.data.inference as Prisma.InputJsonValue, systemPrompt: parsed.data.systemPrompt };
    try {
        if (id) {
            const updated = await prisma.polarModelPreset.updateMany({ where: { id, ownerId }, data });
            return updated.count ? { id } : "missing";
        }
        if ((await prisma.polarModelPreset.count({ where: { ownerId } })) >= PRESETS_MAX) return "limit";
        const created = await prisma.polarModelPreset.create({ data: { ownerId, ...data }, select: { id: true } });
        return { id: created.id };
    } catch (error) {
        if (isUnique(error)) return "exists";
        throw error;
    }
}

export async function deletePreset(ownerId: string, id: string): Promise<boolean> {
    const deleted = await prisma.polarModelPreset.deleteMany({ where: { id, ownerId } });
    return deleted.count > 0;
}

/** Choose a preset for a model, or none (`presetId` null) to use the model's own defaults. */
export async function pickPreset(ownerId: string, modelKey: unknown, presetId: string | null): Promise<PresetRefusal | null> {
    if (!isModelKey(modelKey)) return "invalid";
    if (presetId === null) {
        await prisma.polarModelPresetPick.deleteMany({ where: { ownerId, modelKey } });
        return null;
    }
    const preset = await prisma.polarModelPreset.findFirst({ where: { id: presetId, ownerId }, select: { id: true } });
    if (!preset) return "missing";
    const existing = await prisma.polarModelPresetPick.findUnique({ where: { ownerId_modelKey: { ownerId, modelKey } }, select: { id: true } });
    if (!existing && (await prisma.polarModelPresetPick.count({ where: { ownerId } })) >= PICKS_MAX) return "limit";
    await prisma.polarModelPresetPick.upsert({
        where: { ownerId_modelKey: { ownerId, modelKey } },
        create: { ownerId, modelKey, presetId },
        update: { presetId }
    });
    return null;
}

/** The preset a model answers this person with, or null. */
export async function presetFor(ownerId: string, modelKey: string): Promise<{ inference: params.InferenceParams; systemPrompt: string } | null> {
    const pick = await prisma.polarModelPresetPick.findUnique({
        where: { ownerId_modelKey: { ownerId, modelKey } },
        select: { preset: { select: { ownerId: true, inference: true, systemPrompt: true } } }
    });
    // The pick and its preset are both the owner's; checked again all the same.
    if (!pick || pick.preset.ownerId !== ownerId) return null;
    return { inference: params.readInference(pick.preset.inference), systemPrompt: pick.preset.systemPrompt };
}
