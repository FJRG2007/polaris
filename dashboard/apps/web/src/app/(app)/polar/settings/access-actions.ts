"use server";

/** Polar settings > Access. The checks and the writes are `company/admin.ts`. */

import { z } from "zod";
import { requireUser } from "@/lib/session";
import * as admin from "@/lib/polar/company/admin";
import type { AccessPage } from "@/lib/polar/company/shared";

export type AccessResult<T = null> = { ok: true; value: T } | { ok: false; error: "refused" | "invalid" | "failed" };

async function guarded<T>(run: () => Promise<T>): Promise<AccessResult<T>> {
    try {
        return { ok: true, value: await run() };
    } catch (error) {
        if (error instanceof admin.CompanyRefused) return { ok: false, error: "refused" };
        if (error instanceof z.ZodError) return { ok: false, error: "invalid" };
        console.error("polar access: action failed", error instanceof Error ? error.message : error);
        return { ok: false, error: "failed" };
    }
}

export async function accessPageAction(scope: unknown): Promise<AccessResult<AccessPage>> {
    return guarded(async () => admin.accessPage(await requireUser(), scope));
}

export async function savePolicyAction(scope: unknown, input: unknown): Promise<AccessResult> {
    return guarded(async () => {
        await admin.savePolicy(await requireUser(), scope, input);
        return null;
    });
}

export async function saveLimitAction(scope: unknown, input: unknown): Promise<AccessResult> {
    return guarded(async () => {
        await admin.saveLimit(await requireUser(), scope, input);
        return null;
    });
}

export async function removeLimitAction(scope: unknown, id: unknown): Promise<AccessResult> {
    return guarded(async () => {
        await admin.removeLimit(await requireUser(), scope, z.string().uuid().parse(id));
        return null;
    });
}

export async function decideRequestAction(input: unknown): Promise<AccessResult<boolean>> {
    return guarded(async () => admin.decide(await requireUser(), input));
}
