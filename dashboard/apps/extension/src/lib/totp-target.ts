/**
 * Which saved login a new authenticator key belongs to.
 *
 * The one whose name matches the account on the setup, or the only one the site
 * has. With several and no way to tell, none: a key added to the wrong account
 * is a second factor lost from the right one.
 */

export interface TargetLogin {
    readonly id: string;
    readonly name: string;
    readonly username: string | null;
    readonly email?: string | null;
}

export function targetFor<T extends TargetLogin>(
    saved: readonly T[],
    names: readonly string[]
): T | null {
    for (const name of names) {
        const wanted = name.trim().toLowerCase();
        if (!wanted) continue;
        const same = saved.filter((item) =>
            [item.username, item.email].some(
                (value) => (value ?? "").trim().toLowerCase() === wanted
            )
        );
        if (same.length === 1) return same[0]!;
        if (same.length > 1) return null;
    }
    // The only login here, unless the setup names an account that is not it.
    const [only] = saved;
    if (saved.length !== 1 || !only) return null;
    const theirs = (only.username || only.email || "").toLowerCase();
    const named = names.find((name) => name.includes("@"))?.toLowerCase();
    return named && theirs.includes("@") && named !== theirs ? null : only;
}
