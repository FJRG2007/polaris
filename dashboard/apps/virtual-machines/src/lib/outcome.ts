/**
 * How an action answers: what it made, or one sentence the person can act on.
 * A `VmRefusal` is shown as written and an engine refusal by its code; anything
 * else is logged by name only and replaced with a generic sentence, since it
 * may name addresses, paths or the hypervisor's own internals.
 *
 * Server-only.
 */

import { vmT } from "./i18n";
import { VmRefusal } from "./service";
import { EngineError } from "./engine/types";

export type Outcome<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly error: string };

export async function outcome<T extends object>(work: () => Promise<T>): Promise<Outcome<T>> {
    try {
        return { ok: true, ...(await work()) };
    } catch (caught) {
        if (caught instanceof VmRefusal) return { ok: false, error: caught.message };
        if (caught instanceof Error && /NEXT_(REDIRECT|NOT_FOUND)|HTTP_ERROR_FALLBACK/.test(caught.message)) throw caught;
        const t = await vmT();
        if (caught instanceof EngineError) {
            console.error(`polaris: virtual-machines engine refused (${caught.code})`);
            return { ok: false, error: t(`engine.${caught.code}`) };
        }
        console.error("polaris: a virtual-machines action failed:", caught instanceof Error ? caught.name : "error");
        return { ok: false, error: t("errors.generic") };
    }
}

export async function invalid(): Promise<{ readonly ok: false; readonly error: string }> {
    return { ok: false, error: (await vmT())("errors.checkInput") };
}
