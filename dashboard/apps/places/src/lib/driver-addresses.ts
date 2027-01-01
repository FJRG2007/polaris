/**
 * A driver that is handed a MAC wherever its connection asked for an address.
 *
 * The registry lets every address field take a hardware (MAC) address
 * (`ConnectionField.address`), and what is stored is the MAC. No driver knows
 * that: each one is wrapped here, once, by the account layer, so it is handed
 * credentials whose MAC has become the IP the device answers on right now - and
 * whatever it hands back to be stored (a bridge's key next to its address, a
 * renewed sign-in) has that IP turned back into the MAC, so the next use looks
 * it up again instead of dialing an address the router may lend to somebody
 * else.
 *
 * When a call fails because the device did not answer, the MAC is looked up
 * afresh - the router may have moved it - and the call is made once more at the
 * new address. That is what keeps a device given by MAC working through a DHCP
 * change with nobody touching anything.
 *
 * An address field that holds an IP rather than a MAC is followed the same way,
 * once its MAC is known. The first call that succeeds against an IP records the
 * MAC it answers as (from the neighbor table, which includes what the routers
 * list), kept beside the address in the sealed credentials under `<key>@mac`;
 * when a later call finds the device silent, that MAC is looked up, the call
 * repeated at the new address, and the stored address replaced by the next
 * `renew`. Nothing is written on the router, and a device is looked for at most
 * every few minutes.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";
import * as registry from "./device-connections";
import { keepNeighbors } from "./integrations/lan-unit";
import { canonicalMac, mayRediscover } from "./address-follow";
import { forgetMac, locateMac, macsAt, type OwnLookup } from "./integrations/mac-locate";
import {
    DriverError,
    type Credentials,
    type DeviceDriver,
    type DeviceBatching,
    type DevicePairing
} from "./drivers/contract";
import type { WakeTarget } from "./drivers/contract";

/** One address field given as a MAC, and where it was found for this call. */
interface Located {
    readonly key: string;
    readonly mac: string;
    readonly address: string;
}

/** The suffix of the credential key that holds the MAC an IP-valued address
 *  field answered as. */
export const MAC_SUFFIX = "@mac";

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/** One address field that holds an IP, and the MAC it is known by if any. */
interface Followed {
    readonly key: string;
    readonly ip: string;
    readonly mac: string | null;
}

/** What `run` learned or moved, kept until the next `renew` writes it down. */
const learned = new Map<string, string>();
const moved = new Map<string, string>();
const tried = new Map<string, number>();

/** For tests. */
export function resetFollowing(): void {
    learned.clear();
    moved.clear();
    tried.clear();
}

const tag = (connection: string, key: string, ip: string) => `${connection}|${key}|${ip}`;

/** The credentials without the bookkeeping keys, which no driver reads. */
function bare(credentials: Credentials): Credentials {
    return Object.fromEntries(
        Object.entries(credentials).filter(([key]) => !key.endsWith(MAC_SUFFIX))
    );
}

/** The address fields of a connection that hold an IPv4 address. */
function followed(connection: string, credentials: Credentials): Followed[] {
    const declared = registry.deviceConnection(connection)?.fields ?? [];
    return declared.flatMap((field) => {
        const value = credentials[field.key]?.trim();
        if (field.address !== true || !value || !IPV4.test(value)) return [];
        return [
            { key: field.key, ip: value, mac: canonicalMac(credentials[field.key + MAC_SUFFIX]) }
        ];
    });
}

/** The hardware addresses a connection's address fields are known by: typed as
 *  one, or learned while the device answered at its IP. */
function wakeTargets(connection: string, credentials: Credentials): WakeTarget[] {
    const typed = macFields(connection, bare(credentials)).map(({ mac }) => ({
        mac,
        address: ""
    }));
    const known = followed(connection, credentials).flatMap((one) => {
        const mac = one.mac ?? canonicalMac(learned.get(tag(connection, one.key, one.ip)));
        return mac ? [{ mac, address: one.ip }] : [];
    });
    return [...typed, ...known];
}

/** The sentence for a MAC nothing answers as. Shaped in `refusal-text.ts`. */
export function macNotFound(mac: string): string {
    return `Nothing on this network answers as ${mac}. Check the device is switched on and on the same network as Polaris, or type its IP address instead.`;
}

/** Whether a connection has any address field given as a MAC in these
 *  credentials. Most do not, and they are passed straight through. */
function macFields(connection: string, credentials: Credentials) {
    const declared = registry.deviceConnection(connection)?.fields ?? [];
    return declared.flatMap((field) => {
        const mac = registry.fieldMac(field, credentials[field.key]);
        return mac ? [{ key: field.key, mac }] : [];
    });
}

async function locate(
    connection: string,
    credentials: Credentials,
    own: OwnLookup | undefined,
    previous?: readonly Located[]
): Promise<{ credentials: Credentials; located: Located[] }> {
    const wanted = macFields(connection, credentials);
    if (wanted.length === 0) return { credentials, located: [] };
    const located: Located[] = [];
    const resolved: Record<string, string> = { ...credentials };
    for (const { key, mac } of wanted) {
        const before = previous?.find((entry) => entry.key === key)?.address;
        const address = await locateMac(
            mac,
            before ? { fresh: true, avoid: before, own } : { own }
        );
        if (!address) throw new DriverError(macNotFound(mac), "unreachable");
        located.push({ key, mac, address });
        resolved[key] = address;
    }
    return { credentials: resolved, located };
}

/** What a driver handed back, with the addresses it was given turned back into
 *  the MACs they came from. */
function restore(
    returned: Credentials | null | void,
    located: readonly Located[]
): Credentials | null | void {
    if (!returned || located.length === 0) return returned;
    const next: Record<string, string> = { ...returned };
    for (const { key, mac, address } of located) {
        if (next[key]?.trim() === address) next[key] = mac;
    }
    return next;
}

/**
 * Run one call with the MACs resolved. A device that did not answer at the
 * address it was found at is looked for once more, and the call repeated if it
 * turned up somewhere else.
 */
async function run<T>(
    connection: string,
    credentials: Credentials,
    own: OwnLookup | undefined,
    call: (resolved: Credentials) => Promise<T>
): Promise<{ value: T; located: Located[] }> {
    // Every local driver goes through here: a device that misses broadcast ARP
    // is reachable before it is dialed.
    if (registry.deviceConnection(connection)?.reach === "same-network") await keepNeighbors();
    const stored = bare(credentials);
    const ips = followed(connection, credentials);
    const first = await locate(connection, stored, own);
    try {
        const value = await call(first.credentials);
        void learn(connection, ips);
        return { value, located: first.located };
    } catch (caught) {
        if (!(caught instanceof DriverError) || caught.kind !== "unreachable") throw caught;
        const known = ips.filter((one) => one.mac !== null);
        if (first.located.length === 0 && known.length === 0) throw caught;
        for (const { mac } of first.located) forgetMac(mac);
        const again = await locate(connection, stored, own, first.located).catch(() => null);
        const next: Record<string, string> = { ...(again?.credentials ?? first.credentials) };
        const followedTo: Followed[] = [];
        for (const one of known) {
            const look = `look|${tag(connection, one.key, one.ip)}`;
            if (!mayRediscover(tried.get(look), Date.now())) continue;
            tried.set(look, Date.now());
            const address = await locateMac(one.mac!, { fresh: true, avoid: one.ip }).catch(
                () => null
            );
            if (address && address !== one.ip && IPV4.test(address)) {
                next[one.key] = address;
                followedTo.push(one);
            }
        }
        const changed =
            followedTo.length > 0 ||
            again?.located.some((entry, index) => entry.address !== first.located[index]?.address);
        if (!changed) throw caught;
        const value = await call(next);
        // The call worked at the new address: it is where the device is now.
        for (const one of followedTo)
            moved.set(tag(connection, one.key, one.ip), next[one.key] as string);
        return { value, located: again?.located ?? first.located };
    }
}

/** Record the MAC of each IP-valued address field that just answered and has no
 *  MAC yet, at most every few minutes per address. Never throws. */
async function learn(connection: string, ips: readonly Followed[]): Promise<void> {
    const unknown = ips.filter(
        (one) =>
            one.mac === null &&
            !learned.has(tag(connection, one.key, one.ip)) &&
            mayRediscover(tried.get(tag(connection, one.key, one.ip)), Date.now())
    );
    if (unknown.length === 0) return;
    for (const one of unknown) tried.set(tag(connection, one.key, one.ip), Date.now());
    try {
        const macs = await macsAt(unknown.map((one) => one.ip));
        for (const one of unknown) {
            const mac = macs.get(one.ip);
            if (mac) learned.set(tag(connection, one.key, one.ip), mac);
        }
    } catch {
        // The neighbor table could not be read: tried again later.
    }
}

/** The driver, taking MACs where its connection takes addresses. A driver that
 *  can find its own units by MAC (`locate`) is asked that way too, which is what
 *  works where the host's neighbor table cannot be read. */
export function withAddresses(driver: DeviceDriver): DeviceDriver {
    const id = driver.connection;
    const own: OwnLookup | undefined = driver.locate?.bind(driver);
    const pair: DevicePairing | undefined = driver.pair
        ? {
              start: async (fields) =>
                  (await run(id, fields, own, (resolved) => driver.pair!.start(resolved))).value,
              poll: async (fields, state) => {
                  const { value, located } = await run(id, fields, own, (resolved) =>
                      driver.pair!.poll(resolved, state)
                  );
                  return value.done
                      ? { ...value, credentials: restore(value.credentials, located) ?? {} }
                      : value;
              },
              ...(driver.pair.file ? { file: driver.pair.file.bind(driver.pair) } : {})
          }
        : undefined;
    function addressedBatching(batching: DeviceBatching): DeviceBatching {
        const { send } = batching;
        if (!send) return batching;
        return {
            ...batching,
            send: async (credentials, writes) =>
                (
                    await run(id, credentials, own, async (resolved) => {
                        const results = await send(resolved, writes);
                        // Nothing got through: thrown, so a unit that moved is
                        // looked for as for one command.
                        const [first] = results;
                        if (
                            first?.status === "rejected" &&
                            first.reason instanceof DriverError &&
                            first.reason.kind === "unreachable" &&
                            results.every((each) => each.status === "rejected")
                        )
                            throw first.reason;
                        return results;
                    })
                ).value
        };
    }
    // `listen` or `polledBecause`, one of the two, as the driver declared it.
    return {
        connection: id,
        ...(driver.silentWhenOff ? { silentWhenOff: true } : {}),
        async verify(credentials) {
            const { value, located } = await run(id, credentials, own, (resolved) =>
                driver.verify(resolved)
            );
            return restore(value, located) ?? undefined;
        },
        list: async (credentials) =>
            (await run(id, credentials, own, (resolved) => driver.list(resolved))).value,
        act: async (credentials, device, action, command) => {
            const send = async () =>
                (
                    await run(id, credentials, own, (resolved) =>
                        driver.act(resolved, device, action, command)
                    )
                ).value;
            if (action !== "turn-on" || !driver.wake) return send();
            try {
                return await send();
            } catch (caught) {
                if (!(caught instanceof DriverError) || caught.kind !== "unreachable") throw caught;
                await driver.wake(wakeTargets(id, credentials), async () => void (await send()));
            }
        },
        ...(driver.batching ? { batching: addressedBatching(driver.batching) } : {}),
        ...(driver.history
            ? {
                  history: async (credentials: Credentials, limit: number) =>
                      (
                          await run(id, credentials, own, (resolved) =>
                              driver.history!(resolved, limit)
                          )
                      ).value
              }
            : {}),
        ...(driver.listen
            ? {
                  listen: async (
                      credentials: Credentials,
                      changed: (externalIds: readonly string[]) => void,
                      signal: AbortSignal,
                      live: (covered: boolean) => void
                  ) =>
                      (
                          await run(id, credentials, own, (resolved) =>
                              driver.listen!(resolved, changed, signal, live)
                          )
                      ).value
              }
            : { polledBecause: driver.polledBecause }),
        ...(driver.probe
            ? {
                  probe: async (credentials: Credentials, externalIds: readonly string[]) =>
                      (
                          await run(id, credentials, own, (resolved) =>
                              driver.probe!(resolved, externalIds)
                          )
                      ).value
              }
            : {}),
        async renew(credentials: Credentials) {
            const renewed = driver.renew
                ? await run(id, credentials, own, (resolved) => driver.renew!(resolved))
                : null;
            const renewal = renewed ? (restore(renewed.value, renewed.located) ?? null) : null;
            const base: Record<string, string> = { ...(renewal ?? credentials) };
            let changed = renewal !== null;
            for (const one of followed(id, credentials)) {
                const at = tag(id, one.key, one.ip);
                const to = moved.get(at);
                const mac = canonicalMac(learned.get(at)) ?? one.mac;
                if (to && one.mac) {
                    base[one.key] = to;
                    moved.delete(at);
                    changed = true;
                }
                if (mac && base[one.key + MAC_SUFFIX] !== mac) {
                    base[one.key + MAC_SUFFIX] = mac;
                    changed = true;
                }
                learned.delete(at);
            }
            return changed ? base : null;
        },
        ...(driver.forget
            ? {
                  forget: async (credentials: Credentials) =>
                      (await run(id, credentials, own, (resolved) => driver.forget!(resolved)))
                          .value
              }
            : {}),
        ...(pair ? { pair } : {}),
        ...(driver.identity ? { identity: driver.identity.bind(driver) } : {}),
        ...(driver.discover ? { discover: driver.discover.bind(driver) } : {}),
        ...(driver.locate ? { locate: driver.locate.bind(driver) } : {}),
        ...(driver.carryIds ? { carryIds: driver.carryIds.bind(driver) } : {})
    } as DeviceDriver;
}

/** Say, in the audit trail, which address fields of an account a renewal
 *  moved to where their MAC answers now. Never throws. */
export async function announceMoves(
    accountId: string,
    connection: string,
    before: Credentials,
    after: Credentials
): Promise<void> {
    for (const one of followed(connection, before)) {
        const to = after[one.key]?.trim();
        if (!to || to === one.ip || !canonicalMac(after[one.key + MAC_SUFFIX])) continue;
        await host.auditService
            .recordAudit({
                actorId: null,
                action: "places.device.address-followed",
                targetType: "place-device-account",
                targetId: accountId,
                metadata: { connection, field: one.key, from: one.ip, to }
            })
            .catch(() => undefined);
    }
}
