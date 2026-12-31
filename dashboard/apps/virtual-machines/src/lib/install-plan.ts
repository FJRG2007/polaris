/**
 * What setting Incus up on an enrolled server runs, decided from what the
 * server says about itself. Pure, so it is tested without a server.
 */

/** One command, as separate words, and what it reads. */
export interface InstallStep {
    readonly argv: readonly string[];
    readonly input?: string;
}

const APT = ["env", "DEBIAN_FRONTEND=noninteractive", "NEEDRESTART_MODE=l", "apt-get"] as const;
const APT_INCUS: readonly InstallStep[] = [{ argv: [...APT, "update"] }, { argv: [...APT, "install", "-y", "-o", "Dpkg::Options::=--force-confold", "incus"] }];

/**
 * The releases the Incus maintainers build the current version for. What these
 * distributions carry themselves is years behind, or nothing, and cannot hand a
 * running machine over to another server.
 */
const MAINTAINED: Readonly<Record<string, readonly string[]>> = { ubuntu: ["jammy", "noble", "resolute"], debian: ["bookworm", "trixie"] };

const KEY_PATH = "/etc/apt/keyrings/zabbly.asc";
const SOURCE_PATH = "/etc/apt/sources.list.d/zabbly-incus-stable.sources";

/**
 * What installs Incus on this distribution, or brings it up to date where it is
 * already installed; null where Polaris does not know how.
 */
export function installSteps(osRelease: string): readonly InstallStep[] | null {
    const field = (key: string) => new RegExp(`^${key}="?([^"\\n]*)"?$`, "m").exec(osRelease)?.[1]?.toLowerCase() ?? "";
    const id = field("ID");
    const ids = [id, ...field("ID_LIKE").split(/\s+/)];
    const version = Number.parseFloat(field("VERSION_ID"));
    const release = field("VERSION_CODENAME");
    if (MAINTAINED[id]?.includes(release)) {
        const source = `Enabled: yes\nTypes: deb\nURIs: https://pkgs.zabbly.com/incus/stable\nSuites: ${release}\nComponents: main\nSigned-By: ${KEY_PATH}\n`;
        return [
            { argv: ["mkdir", "-p", "/etc/apt/keyrings"] },
            { argv: ["tee", KEY_PATH], input: MAINTAINERS_KEY },
            { argv: ["tee", SOURCE_PATH], input: source },
            ...APT_INCUS
        ];
    }
    if ((id === "ubuntu" && version >= 24.04) || (id === "debian" && version >= 13)) return APT_INCUS;
    if (ids.includes("fedora")) return [{ argv: ["dnf", "install", "-y", "incus"] }, { argv: ["dnf", "upgrade", "-y", "incus"] }];
    if (ids.includes("arch")) return [{ argv: ["pacman", "-S", "--noconfirm", "--needed", "incus"] }];
    return null;
}

/**
 * The key the packages are signed with, kept here so that nothing a server
 * downloads decides what it trusts. Published fingerprint:
 * 4EFC 5906 96CB 15B8 7C73 A3AD 82CC 8797 C838 DCFD, valid until 2030-08-17.
 */
const MAINTAINERS_KEY = `-----BEGIN PGP PUBLIC KEY BLOCK-----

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
=tHYp
-----END PGP PUBLIC KEY BLOCK-----
`;

/** `core.https_address` as the address and port to reach on that server's loopback. */
export function loopbackTarget(setting: string): { address: string; port: number } {
    const match = /^(?:\[([^\]]*)\]|([^:]*))(?::(\d{1,5}))?$/.exec(setting.trim());
    const bound = (match?.[1] ?? match?.[2] ?? "").trim();
    const port = match?.[3] ? Number(match[3]) : 8443;
    const wildcard = bound === "" || bound === "0.0.0.0" || bound === "::";
    return { address: wildcard ? "127.0.0.1" : bound, port };
}
