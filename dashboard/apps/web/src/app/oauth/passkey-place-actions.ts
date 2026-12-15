"use server";

/**
 * Where passkeys stand on the address a screen is on, for the client check that
 * decides which relying party its prompts run under (`lib/passkey-relying-party`).
 * Kept apart from the sign-in actions so the account pages that ask it do not
 * pull those in.
 */

import { headers } from "next/headers";
import { passkeyHere } from "@/lib/auth";

/**
 * Where passkeys stand on this request's address: the main host they are shared
 * from, whether this address is the main host (or a name under it), and whether
 * it is one of the hosts the main host lists. Public facts - the list itself is
 * served at `/.well-known/webauthn`.
 */
export async function passkeyPlace(): Promise<{
    main: string | null;
    onMain: boolean;
    related: boolean;
}> {
    const here = await passkeyHere(await headers()).catch(() => null);
    const main = here?.main ?? null;
    const onMain = Boolean(here && main && (here.own === main || here.own.endsWith(`.${main}`)));
    return { main, onMain, related: Boolean(here?.related) };
}
