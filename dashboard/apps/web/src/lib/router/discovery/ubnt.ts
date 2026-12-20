/**
 * Ubiquiti's discovery protocol, as every UniFi device answers it on UDP 10001:
 * a four-byte request, and a reply of type-length-value fields saying what the
 * device is, where it is, and whether it still has its factory configuration
 * (not adopted by anything). The field numbers are the ones nmap's
 * `ubiquiti-discovery` script reads. Pure.
 */

export const UBNT_PORT = 10001;
/** Version 1, command 0 (discover), no payload. */
export const UBNT_REQUEST = Uint8Array.from([0x01, 0x00, 0x00, 0x00]);

export interface UbntDevice {
    readonly mac: string;
    /** The address the device answered from, which is the one to reach it at. */
    readonly address: string;
    /** Every address it reported holding (an AP keeps its fallback one beside its lease). */
    readonly addresses: readonly string[];
    /** The full model ("UAP-AC-Pro-Gen2"), else the short platform code. */
    readonly model: string | null;
    readonly platform: string | null;
    readonly hostname: string | null;
    readonly firmware: string | null;
    /** True: still on its factory configuration, adopted by nothing. Null: it did not say. */
    readonly factoryDefault: boolean | null;
    readonly uptimeSeconds: number | null;
}

const TEXT_MAX = 128;

function macOf(bytes: Uint8Array): string {
    return [...bytes.subarray(0, 6)].map((byte) => byte.toString(16).padStart(2, "0")).join(":");
}

function ipOf(bytes: Uint8Array): string | null {
    return bytes.length === 4 ? [...bytes].join(".") : null;
}

/** Printable text only, cut short: whatever answers on this port is untrusted. */
function textOf(bytes: Uint8Array): string | null {
    const text = new TextDecoder("utf-8", { fatal: false })
        .decode(bytes)
        .replace(/[\p{Cc}\p{Cf}]/gu, "")
        .trim()
        .slice(0, TEXT_MAX);
    return text === "" ? null : text;
}

/**
 * A reply, or null for anything that is not one: a request (ours, echoed back
 * by a broadcast), a wrong version, a length that does not add up, or a field
 * running past the end. `from` is the address it arrived from.
 */
export function parseUbntReply(message: Uint8Array, from: string): UbntDevice | null {
    if (message.length < 4) return null;
    const version = message[0];
    const command = message[1];
    // v1 answers with command 0; v2 devices with 6, 9 or 11.
    if (version === 1 ? command !== 0 : version !== 2 || ![6, 9, 11].includes(command ?? -1))
        return null;
    const length = (message[2]! << 8) | message[3]!;
    if (length === 0 || message.length !== length + 4) return null;
    const view = message.subarray(4);
    let mac: string | null = null;
    const addresses: string[] = [];
    let model: string | null = null;
    let platform: string | null = null;
    let hostname: string | null = null;
    let firmware: string | null = null;
    let factoryDefault: boolean | null = null;
    let uptimeSeconds: number | null = null;
    let at = 0;
    while (at + 3 <= view.length) {
        const type = view[at]!;
        const size = (view[at + 1]! << 8) | view[at + 2]!;
        at += 3;
        if (at + size > view.length) return null;
        const value = view.subarray(at, at + size);
        at += size;
        switch (type) {
            case 0x01:
                if (size >= 6) mac ??= macOf(value);
                break;
            case 0x02: {
                if (size !== 10) break;
                mac ??= macOf(value);
                const ip = ipOf(value.subarray(6));
                if (ip && !addresses.includes(ip)) addresses.push(ip);
                break;
            }
            case 0x03:
                firmware = textOf(value);
                break;
            case 0x0a:
                if (size === 4)
                    uptimeSeconds =
                        ((value[0]! << 24) >>> 0) +
                        (value[1]! << 16) +
                        (value[2]! << 8) +
                        value[3]!;
                break;
            case 0x0b:
                hostname = textOf(value);
                break;
            case 0x0c:
                platform = textOf(value);
                break;
            case 0x14:
            case 0x15:
                model = textOf(value) ?? model;
                break;
            case 0x17:
                // One byte or four; either way any non-zero value is "still default".
                if (size === 1 || size === 4) factoryDefault = value.some((byte) => byte !== 0);
                break;
            default:
                break;
        }
    }
    if (mac === null || mac === "00:00:00:00:00:00") return null;
    return {
        mac,
        address: from,
        addresses,
        model: model ?? platform,
        platform,
        hostname,
        firmware,
        factoryDefault,
        uptimeSeconds
    };
}
