/**
 * What of a visitor's address a site keeps.
 *
 * The default is the network, not the machine: the first three bytes of an IPv4
 * address and the first three groups of an IPv6 one, written as the CIDR block
 * they stand for so nobody mistakes it for a whole address. A site that wants to
 * block or look up individual visitors turns on `storeIp` and keeps all of it.
 */

/** The address as a site stores it: whole when `keep`, its network otherwise. */
export function storedVisitIp(ip: string, keep: boolean): string | null {
    const address = ip.trim();
    if (!address || address === "-") return null;
    if (keep) return address;

    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(address);
    if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;

    // IPv4 carried in an IPv6 address (`::ffff:1.2.3.4`).
    const mapped = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/i.exec(address);
    if (mapped) return `${mapped[1]}.${mapped[2]}.${mapped[3]}.0/24`;

    if (address.includes(":")) {
        const [head = "", tail = ""] = address.split("::");
        const groups = head.split(":").filter(Boolean);
        // `::` stands for zeros; the first three groups are all that is kept either way.
        while (groups.length < 3 && address.includes("::") && tail !== undefined) groups.push("0");
        if (groups.length < 3) return null;
        return `${groups.slice(0, 3).join(":")}::/48`;
    }
    return null;
}
