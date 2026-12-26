/**
 * Which identity a page was drawn for, as one string two tabs can compare.
 *
 * Viewing Polaris as somebody else lives on the session, and every tab of the
 * browser shares that session. A tab drawn before the view started or ended
 * keeps showing the identity it was drawn for while everything it sends is
 * answered as the new one: the banner says "Using Polaris as" an account the
 * session already left, and a form typed there is saved to the other account.
 * Tabs compare this key to find out (`ViewAsSync`).
 *
 * Kept free of server imports so the client component can read the same rule.
 */

/** The parts of a session user the key is made of. */
export interface ViewKeySource {
    readonly id: string;
    readonly viewingAs?: { readonly mode: "user" | "role"; readonly startedAt: string } | null;
}

/** The account shown, the kind of view, and which view it is (two views of the
 *  same account started one after the other are two different pages). */
export function viewKeyOf(user: ViewKeySource): string {
    const view = user.viewingAs;
    return view ? `${user.id}|${view.mode}|${view.startedAt}` : `${user.id}|self`;
}
