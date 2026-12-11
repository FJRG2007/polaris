/**
 * Whether Polaris Vault may hold the authenticator secret being enrolled.
 *
 * A vault that belongs to the same account on the same instance would lose the
 * factor together with the account, so it is shown disabled. The server decides
 * "same" from the instance it runs on and the user id (`getVault(userId)` reads
 * this instance's own database), never from a name; a vault on another instance
 * is a different account and stays allowed.
 */
export type VaultOption = "blocked" | "copy-link";

export function vaultOption(vaultHere: boolean): VaultOption {
    return vaultHere ? "blocked" : "copy-link";
}
