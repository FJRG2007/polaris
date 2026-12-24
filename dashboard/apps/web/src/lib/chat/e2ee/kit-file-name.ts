/**
 * The kit's file name, with the account's username so kits saved from several
 * accounts are told apart. Only characters safe in any file system survive.
 */
export function kitFileName(username: string): string {
    const name = username.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 64);
    return name ? `polaris-recovery-kit-${name}.html` : "polaris-recovery-kit.html";
}
