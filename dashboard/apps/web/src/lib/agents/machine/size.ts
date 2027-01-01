/**
 * How big a session's machine is: a named size, or typed CPU and memory, never
 * above what the administrator allows (`session-capacity`), which is also what
 * a machine gets when nobody chose. Pure and client-safe.
 */

import { z } from "zod";

export const MACHINE_SIZES = ["small", "medium", "large"] as const;
export type MachineSizeName = (typeof MACHINE_SIZES)[number];
export const SIZE_CHOICES = ["", ...MACHINE_SIZES, "custom"] as const;
export type SizeChoice = (typeof SIZE_CHOICES)[number];

export interface Shape {
    readonly cpus: number;
    readonly memoryMb: number;
}

export const SIZE_SHAPES: Readonly<Record<MachineSizeName, Shape>> = {
    small: { cpus: 1, memoryMb: 2048 },
    medium: { cpus: 2, memoryMb: 4096 },
    large: { cpus: 4, memoryMb: 8192 }
};

export const CPUS_MIN = 0.25;
export const MEMORY_MB_MIN = 512;

export const sizeSchema = z
    .object({
        size: z.enum(SIZE_CHOICES),
        cpus: z.number().min(CPUS_MIN).max(256).nullable().default(null),
        memoryMb: z.number().int().min(MEMORY_MB_MIN).max(1024 * 1024).nullable().default(null)
    })
    .refine((value) => value.size !== "custom" || (value.cpus !== null && value.memoryMb !== null), {
        path: ["size"]
    });

export interface SizeSetting {
    readonly size: string;
    readonly cpus: number | null;
    readonly memoryMb: number | null;
}

const within = (shape: Shape, ceiling: Shape): Shape => ({
    cpus: Math.min(shape.cpus, ceiling.cpus),
    memoryMb: Math.min(shape.memoryMb, ceiling.memoryMb)
});

/** What one setting asks for, or null when it leaves it to the next one. */
function asked(setting: SizeSetting | null | undefined): Shape | null {
    if (!setting?.size) return null;
    if (setting.size === "custom")
        return setting.cpus && setting.memoryMb ? { cpus: setting.cpus, memoryMb: setting.memoryMb } : null;
    return SIZE_SHAPES[setting.size as MachineSizeName] ?? null;
}

/** The session's own choice, else its environment's, else the most allowed. */
export function resolveShape(
    session: SizeSetting | null | undefined,
    environment: SizeSetting | null | undefined,
    ceiling: Shape
): Shape {
    return within(asked(session) ?? asked(environment) ?? ceiling, ceiling);
}
