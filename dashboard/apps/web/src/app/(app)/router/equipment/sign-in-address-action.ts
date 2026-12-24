"use server";

/**
 * Where guests would sign in with an account, for the network dialog. A file of
 * its own with nothing imported up front: the dialog imports it, and must not
 * pull the auth stack in with it.
 */

export async function guestSignInHostAction(): Promise<{ host: string | null }> {
    const { requireAdmin } = await import("@/lib/session");
    await requireAdmin();
    const { signInHost } = await import("@/lib/router/portal/sign-in-host");
    return { host: await signInHost() };
}
