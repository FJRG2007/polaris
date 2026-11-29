/**
 * Which `.local` name this box may claim, and how to tell that another box already
 * holds it. Pure, so the decisions are asserted in a test; the responder does the I/O.
 *
 * The scheme is the one Avahi and Bonjour use (RFC 6762 sections 8 and 9): probe a
 * name before using it, and when another host answers, take the next one -
 * `polaris-2.local`, `polaris-3.local` - the way Avahi turns `host.local` into
 * `host-2.local` (`avahi_alternative_host_name` in avahi-common/alternative.c) and Bonjour
 * appends " (2)" to a service instance name. The choice is persisted on the box's
 * volume so a reboot asks for the same name again, and a box that renamed never
 * moves back: the name it gave up belongs to whoever had it first.
 *
 * The wildcard for deployed apps follows the index: index 1 keeps `*.plr.local`, the
 * name every existing install already hands out, and index N answers `*.plr-N.local`
 * instead. A wildcard cannot be probed, so it is tied to the host name it came with.
 */

/** Highest suffix tried before starting over; a LAN with 99 Polaris boxes is not one. */
export const MAX_INDEX = 99;

/** `polaris`, then `polaris-2`, `polaris-3`... */
export function hostFor(base, index) {
    return index <= 1 ? base : `${base}-${index}`;
}

/** The wildcard domain for deployed apps at this index, without a leading dot. */
export function appDomainFor(index) {
    return index <= 1 ? "plr.local" : `plr-${index}.local`;
}

/** The DNS-SD service instance label, Bonjour style: "Polaris", "Polaris (2)". */
export function serviceFor(index) {
    return index <= 1 ? "Polaris" : `Polaris (${index})`;
}

/** Everything the responder claims at one index. */
export function claimAt(base, index) {
    const host = hostFor(base, index);
    return {
        base,
        index,
        host,
        fqdn: `${host}.local`,
        appDomain: appDomainFor(index),
        service: `${serviceFor(index)}._http._tcp.local`
    };
}

/** The index to try after a conflict, wrapping instead of growing without bound. */
export function nextIndex(index) {
    return index >= MAX_INDEX ? 1 : index + 1;
}

/**
 * The index stored on the volume, or 1. A stored index for another base name (the
 * operator renamed the box) does not apply, and anything unreadable starts over.
 */
export function storedIndex(text, base) {
    try {
        const parsed = JSON.parse(text);
        if (parsed?.base !== base) return 1;
        const index = Number(parsed.index);
        return Number.isInteger(index) && index >= 1 && index <= MAX_INDEX ? index : 1;
    } catch {
        return 1;
    }
}

/** What the responder writes for the dashboard once a name is claimed. */
export function storedText(claim) {
    return `${JSON.stringify(claim)}\n`;
}

function lower(name) {
    return String(name ?? "").toLowerCase();
}

/**
 * Whether a received record contradicts what this box claims: an address for our
 * name that is not one of ours, or our service instance pointing at another host.
 * A record carrying our own address is our own packet looped back, never a conflict.
 */
export function conflictingRecord(record, claim, ownIps) {
    const name = lower(record?.name);
    if (record?.type === "A" && name === claim.fqdn) return !ownIps.includes(record.data);
    if (record?.type === "SRV" && name === lower(claim.service)) {
        return lower(record.data?.target) !== claim.fqdn;
    }
    return false;
}

/** Whether any answer or additional record in a packet conflicts with the claim. */
export function packetConflicts(packet, claim, ownIps) {
    const records = [...(packet?.answers ?? []), ...(packet?.additionals ?? [])];
    return records.some((record) => conflictingRecord(record, claim, ownIps));
}

function ipv4Bytes(ip) {
    return String(ip)
        .split(".")
        .map((part) => Number(part) & 0xff);
}

/**
 * RFC 6762 section 8.2 simultaneous probe tiebreak, for the A record: when another
 * host probes the same name at the same moment, the lexicographically greater rdata
 * wins and the other defers one second and probes again. True when the packet is
 * such a probe and this box loses.
 */
export function losesTiebreak(packet, claim, ownIp) {
    const asksForUs = (packet?.questions ?? []).some((q) => lower(q.name) === claim.fqdn);
    if (!asksForUs) return false;
    const theirs = (packet?.authorities ?? []).find(
        (record) => record.type === "A" && lower(record.name) === claim.fqdn && record.data !== ownIp
    );
    if (!theirs) return false;
    const mine = ipv4Bytes(ownIp);
    const other = ipv4Bytes(theirs.data);
    for (let i = 0; i < 4; i++) {
        if (mine[i] !== other[i]) return mine[i] < other[i];
    }
    return false;
}
