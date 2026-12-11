"use server";

/**
 * The person's hooks, from Polar's settings: saving one scope's, and a test
 * run of the http hooks an event matches (through the vetted fetch, as Chat
 * runs them). Command hooks never run here: they run in a session's sandbox,
 * and the test reads a sample of their output instead (`polar-hooks.tsx`).
 * Somebody viewing as another account reads, and never writes.
 */

import { z } from "zod";
import { requireUser } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { polarAccessFor } from "@/lib/polar/access";
import { getTranslations } from "@/lib/i18n/request";
import * as store from "@/lib/polar/user-hooks/store";
import * as schema from "@/lib/polar/user-hooks/schema";
import * as runner from "@/lib/polar/user-hooks/runner";
import { chatExecutors } from "@/lib/polar/user-hooks/chat";
import type { HookOutcome } from "@/lib/polar/user-hooks/outcome";

type Result<T> = { ok: true; value: T } | { ok: false; error: string; issues?: readonly schema.HookIssue[] };

async function caller(write: boolean): Promise<{ id: string } | { error: string }> {
    const t = await getTranslations("polar");
    const user = await requireUser();
    const access = await polarAccessFor(user.id);
    if (!access.use) return { error: t("settings.hooks.errors.noAccess") };
    if (write && user.viewingAs) return { error: t("settings.hooks.errors.viewingAs") };
    return { id: user.id };
}

const textSchema = z.string().max(schema.CONFIG_BYTES_MOST * 2);

export async function saveHooks(scope: unknown, text: unknown): Promise<Result<store.StoredHookSet | null>> {
    const t = await getTranslations("polar");
    const who = await caller(true);
    if ("error" in who) return { ok: false, error: who.error };
    const ref = store.scopeSchema.safeParse(scope);
    const body = textSchema.safeParse(text);
    if (!ref.success || !body.success) return { ok: false, error: t("settings.hooks.errors.invalid") };
    const saved = await store.saveHookSet(who.id, ref.data, body.data);
    if (saved && "problem" in saved) {
        return {
            ok: false,
            error: t(`settings.hooks.errors.${saved.problem}`),
            ...(saved.problem === "issues" ? { issues: saved.issues } : {})
        };
    }
    return { ok: true, value: saved };
}

const testSchema = z.object({
    event: z.enum(schema.HOOK_EVENTS),
    input: z.record(z.string(), z.unknown())
});

/** The http hooks `event` matches in `text`, run once against a sample input. */
export async function testHttpHooks(text: unknown, request: unknown): Promise<Result<HookOutcome>> {
    const t = await getTranslations("polar");
    const who = await caller(false);
    if ("error" in who) return { ok: false, error: who.error };
    const body = textSchema.safeParse(text);
    const asked = testSchema.safeParse(request);
    if (!body.success || !asked.success) return { ok: false, error: t("settings.hooks.errors.invalid") };
    if (!(await rateLimit(`polar-hooks-test:${who.id}`, 10, 60_000)).ok) {
        return { ok: false, error: t("settings.hooks.errors.rateLimited") };
    }
    const parsed = schema.parseHooksText(body.data);
    if ("problem" in parsed) return { ok: false, error: t(`settings.hooks.errors.${parsed.problem}`) };
    const input: runner.HookInput = {
        session_id: "test",
        transcript_path: "",
        cwd: "",
        permission_mode: "default",
        ...asked.data.input,
        hook_event_name: asked.data.event
    };
    // Only http: a command needs a sandbox, a prompt a model turn of its own.
    const run = await runner.runHooks(
        [{ label: "test", config: parsed.hooks }],
        asked.data.event,
        input,
        { http: chatExecutors(null).http },
        AbortSignal.timeout(60_000)
    );
    return { ok: true, value: run.outcome };
}
