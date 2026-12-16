/**
 * The first-run setup of the UniFi Network Application, done by Polaris so the
 * operator never sees the wizard. The calls are the ones the application's own
 * setup page makes (read from its bundle); the cloud registration is left out.
 *
 * Every step is safe to repeat, and `finishSetup` runs them in order with
 * `set-installed` last, so a failure midway is resumed by the next call.
 * Server-only.
 */

import type { Transport } from "./transport";
import { UnifiController, UnifiError } from "./unifi";

/** Why the automatic setup stopped, for the card to say. */
export type SetupFailure = "refused" | "signIn" | "unexpected";

export interface SetupInput {
    readonly base: string;
    readonly username: string;
    readonly password: string;
    readonly site: string;
    readonly name: string;
    readonly email: string;
    readonly timezone: string | null;
}

/** The server's own time zone, when it is an IANA name. */
export function hostTimezone(): string | null {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === "string" && /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(zone) ? zone : null;
}

/** The application answers 4xx with `meta.rc: error` for a step it refuses. */
function refused(error: unknown): boolean {
    return error instanceof UnifiError && error.code === "rejected";
}

/** Creates the administrator on a controller that has none. A refusal means one
 *  may exist already, which the sign-in that follows settles. */
async function addAdmin(input: SetupInput, send: Transport): Promise<void> {
    await send({
        method: "POST",
        url: `${input.base}/api/cmd/sitemgr`,
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
            cmd: "add-default-admin",
            name: input.username,
            email: input.email,
            x_password: input.password
        })
    });
}

/**
 * Brings a controller from its wizard to installed. Resolves null when done,
 * else why it could not. `adminKnown` skips creating the administrator when a
 * sign-in already worked.
 */
export async function finishSetup(input: SetupInput, send: Transport, adminKnown: boolean): Promise<SetupFailure | null> {
    const controller = new UnifiController(
        { base: input.base, username: input.username, password: input.password, site: input.site, unifiOs: false },
        send
    );
    try {
        if (!adminKnown) {
            // Whatever it answers, the sign-in below says whether the account exists.
            await addAdmin(input, send).catch(() => undefined);
            try {
                await controller.sites();
            } catch (error) {
                if (error instanceof UnifiError && (error.code === "auth" || error.code === "rejected")) return "signIn";
                throw error;
            }
        }
        await controller.command("/api/set/setting/super_identity", { name: input.name });
        if (input.timezone) await controller.command("/api/set/setting/locale", { timezone: input.timezone });
        await controller.command("/api/cmd/system", { cmd: "set-installed" });
        return null;
    } catch (error) {
        if (refused(error)) return "refused";
        console.error("polaris: the UniFi controller's setup could not be finished:", error);
        return "unexpected";
    }
}
