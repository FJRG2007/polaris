/**
 * What a failed passkey prompt means for the person holding the key, from the
 * browser's own reason (a DOMException name) instead of one sentence for all.
 *
 * A passkey only answers on the address it was made for, so when this screen is
 * on another address of the same Polaris than the published one, the sentence
 * names the published one.
 */

export type KeyProblem =
    | { key: "securityKey.wrongAddress"; values: { here: string; published: string } }
    | { key: "securityKey.notThisAddress"; values: { here: string } }
    | { key: "securityKey.notRegistered" }
    | { key: "securityKey.notAllowedElsewhere"; values: { published: string } }
    | { key: "securityKey.notAllowed" }
    | { key: "securityKey.notCompleted" };

export function keyProblem(
    reason: string | undefined,
    here: string,
    published: string | null
): KeyProblem {
    const elsewhere = published !== null && published !== here ? published : null;
    if (reason === "SecurityError") {
        return elsewhere
            ? { key: "securityKey.wrongAddress", values: { here, published: elsewhere } }
            : { key: "securityKey.notThisAddress", values: { here } };
    }
    if (reason === "InvalidStateError") return { key: "securityKey.notRegistered" };
    if (reason === "NotAllowedError") {
        return elsewhere
            ? { key: "securityKey.notAllowedElsewhere", values: { published: elsewhere } }
            : { key: "securityKey.notAllowed" };
    }
    return { key: "securityKey.notCompleted" };
}
