/**
 * What a note about a connection calls it: the way in ("Tuya cloud project"),
 * which is what tells a cloud project from the app sign-in that replaced it -
 * and, where two of a house's connections are the same way in, their own names
 * too, so a note never reads as a move from something to itself.
 *
 * Pure, for the server's move notes and the screen's buttons alike.
 */

interface Named {
    readonly id: string;
    readonly label: string;
    readonly connectionLabel: string;
}

export function accountName(account: Named, all: readonly Named[]): string {
    const alike = all.filter((each) => each.connectionLabel === account.connectionLabel);
    if (alike.length < 2) return account.connectionLabel;
    const ownName = alike.filter((each) => each.label === account.label).length === 1;
    const at = alike.findIndex((each) => each.id === account.id);
    return ownName
        ? `${account.connectionLabel} (${account.label})`
        : `${account.connectionLabel} (${at + 1})`;
}
