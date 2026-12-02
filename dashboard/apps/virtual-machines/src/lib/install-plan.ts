/**
 * What setting Incus up on an enrolled server runs, decided from what the
 * server says about itself. Pure, so it is tested without a server.
 */

/** The package manager command that installs Incus on this distribution, or null. */
export function installCommand(osRelease: string): (readonly string[])[] | null {
    const field = (key: string) => new RegExp(`^${key}="?([^"\\n]*)"?$`, "m").exec(osRelease)?.[1]?.toLowerCase() ?? "";
    const ids = [field("ID"), ...field("ID_LIKE").split(/\s+/)];
    const version = Number.parseFloat(field("VERSION_ID"));
    if (ids[0] === "ubuntu" && version >= 24.04) return [APT_UPDATE, APT_INSTALL];
    if (ids[0] === "debian" && version >= 13) return [APT_UPDATE, APT_INSTALL];
    if (ids.includes("fedora")) return [["dnf", "install", "-y", "incus"]];
    if (ids.includes("arch")) return [["pacman", "-S", "--noconfirm", "--needed", "incus"]];
    return null;
}

const APT_UPDATE = ["env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "update"] as const;
const APT_INSTALL = ["env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "install", "-y", "incus"] as const;

/** `core.https_address` as the address and port to reach on that server's loopback. */
export function loopbackTarget(setting: string): { address: string; port: number } {
    const match = /^(?:\[([^\]]*)\]|([^:]*))(?::(\d{1,5}))?$/.exec(setting.trim());
    const bound = (match?.[1] ?? match?.[2] ?? "").trim();
    const port = match?.[3] ? Number(match[3]) : 8443;
    const wildcard = bound === "" || bound === "0.0.0.0" || bound === "::";
    return { address: wildcard ? "127.0.0.1" : bound, port };
}
