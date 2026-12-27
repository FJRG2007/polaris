/**
 * The session the vault's actions run as: the account's own. A view as somebody
 * else (VULN-0067) reads and writes nothing of their vault, and approves no
 * client for it; the vault screen says so instead of offering any of it.
 */

import { requirePermission, type SessionUser } from "@/lib/session";

export async function requireVaultOwner(): Promise<SessionUser> {
    const user = await requirePermission("vault.use");
    // i18n-ignore: never shown, the vault screen is not offered in a view
    if (user.viewingAs) throw new Error("The vault is closed while viewing as another account");
    return user;
}
