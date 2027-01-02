/**
 * The permission modes in which Polar may not sign in with the person's vault.
 * Empty, the default, means it may in every mode, and the extension still asks.
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as perm from "@/lib/polar/permission-mode";

/** The column, typed by hand: the generated client does not know it until
 *  `prisma generate` runs. This is the one place that says its shape. */
function preferences() {
    return prisma.polarPreference as unknown as {
        findUnique(args: {
            where: { userId: string };
            select: { signInOff: true };
        }): Promise<{ signInOff?: string[] } | null>;
        upsert(args: {
            where: { userId: string };
            create: { userId: string; signInOff: string[] };
            update: { signInOff: string[] };
        }): Promise<unknown>;
    };
}

export async function signInOffModes(userId: string): Promise<perm.PermissionMode[]> {
    const row = await preferences().findUnique({
        where: { userId },
        select: { signInOff: true }
    });
    return perm.PERMISSION_MODES.filter((mode) => row?.signInOff?.includes(mode));
}

export async function setSignInOffModes(
    userId: string,
    modes: readonly perm.PermissionMode[]
): Promise<void> {
    const signInOff = perm.PERMISSION_MODES.filter((mode) => modes.includes(mode));
    await preferences().upsert({
        where: { userId },
        create: { userId, signInOff },
        update: { signInOff }
    });
}

/** Whether a turn in this mode is offered sign-in. A switch that cannot be read
 *  reads as off. */
export async function signInOffered(userId: string, mode: perm.PermissionMode): Promise<boolean> {
    try {
        return !(await signInOffModes(userId)).includes(mode);
    } catch (error) {
        console.error("polar: could not read the sign-in switch", error);
        return false;
    }
}
