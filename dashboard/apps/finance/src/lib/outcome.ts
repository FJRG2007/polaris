/**
 * How an action answers: what it made, or one sentence the person can act on.
 *
 * Only a `FinanceRefusal` reaches the screen as written. Anything else - a
 * database error, a host failure - names internals, so it is logged here and
 * replaced with a generic sentence.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";
import { financeT } from "./i18n";
import { FinanceRefusal } from "./errors";
import type { FinancePermission } from "./own-permission";
import { requireActor, type FinanceActor } from "./access";

export type Outcome<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly error: string };

/** Run `work` as whoever is calling, on the shelf they have open, once they may do `need` there. */
export async function outcome<T extends object>(need: FinancePermission, work: (actor: FinanceActor) => Promise<T>): Promise<Outcome<T>> {
    try {
        return { ok: true, ...(await work(await requireActor(need))) };
    } catch (caught) {
        if (caught instanceof FinanceRefusal) return { ok: false, error: (await financeT())(caught.key, caught.values) };
        if (caught instanceof Error && /NEXT_(REDIRECT|NOT_FOUND)/.test(caught.message)) throw caught;
        console.error("polaris: a finance action failed:", caught);
        return { ok: false, error: (await financeT())("errors.generic") };
    }
}

/**
 * Run `work` for a Polaris administrator: what is set up once for the whole
 * instance (the Enable Banking application), from the app's settings in
 * Management. Nobody else gets past the check, on any shelf.
 */
export async function adminOutcome<T extends object>(work: (userId: string) => Promise<T>): Promise<Outcome<T>> {
    try {
        const user = await host.session.requireUser();
        if (!user.isAdmin) throw new FinanceRefusal("errors.adminOnly");
        return { ok: true, ...(await work(user.id)) };
    } catch (caught) {
        if (caught instanceof FinanceRefusal) return { ok: false, error: (await financeT())(caught.key, caught.values) };
        if (caught instanceof Error && /NEXT_(REDIRECT|NOT_FOUND)/.test(caught.message)) throw caught;
        console.error("polaris: a finance admin action failed:", caught);
        return { ok: false, error: (await financeT())("errors.generic") };
    }
}

export async function invalid(): Promise<{ readonly ok: false; readonly error: string }> {
    return { ok: false, error: (await financeT())("errors.checkInput") };
}
