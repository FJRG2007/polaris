/**
 * How an action answers: what it made, or one sentence the person can act on.
 * Only a `RemoteRefusal` reaches the screen as written; anything else is logged
 * and replaced with a generic sentence, because those name internals.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";
import { remoteDesktopsT } from "./i18n";
import { own, type RemoteDesktopsPermission } from "./own-permission";
import type { RemoteDesktopsKey } from "../../messages";

export type Outcome<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly error: string };

/**
 * A refusal shown as written. `sentence` is one another app already wrote for
 * a person (a feed's refusal); without it the message under `key` is shown.
 */
export class RemoteRefusal extends Error {
    constructor(
        readonly key: RemoteDesktopsKey,
        readonly sentence?: string
    ) {
        super(sentence ?? key);
    }
}

type SessionUser = Awaited<ReturnType<typeof host.session.requireUser>>;

/** Run `work` as the caller, who must hold `permission`. */
export async function outcome<T extends object>(
    permission: RemoteDesktopsPermission,
    work: (user: SessionUser) => Promise<T>
): Promise<Outcome<T>> {
    const user = await host.session.requirePermission(own(permission));
    try {
        return { ok: true, ...(await work(user)) };
    } catch (caught) {
        if (caught instanceof RemoteRefusal)
            return { ok: false, error: caught.sentence ?? (await remoteDesktopsT())(caught.key) };
        if (caught instanceof Error && /NEXT_(REDIRECT|NOT_FOUND)/.test(caught.message)) throw caught;
        console.error("polaris: a remote desktops action failed:", caught);
        return { ok: false, error: (await remoteDesktopsT())("errors.generic") };
    }
}
