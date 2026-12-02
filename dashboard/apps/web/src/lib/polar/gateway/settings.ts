/**
 * The deployment's gateway options, set by an administrator in Polar settings
 * > API: the response cache and the Ollama emulation.
 *
 * Both are off by default and every value has its default here, so a
 * deployment that never saved the row behaves exactly as before this existed
 * (CLAUDE.md: a setting needs a working default in code). The row is read at
 * most every `READ_MS` per process: the gateway asks on every call, and a
 * setting is not worth a query per request. A row that cannot be read or no
 * longer parses reads as the defaults, which turn both features off.
 *
 * Server-only.
 */

import { getSetting, setSetting } from "@/lib/setting-store";
import {
    DEFAULT_GATEWAY_SETTINGS,
    GATEWAY_SETTINGS_KEY,
    gatewaySettingsSchema,
    parseGatewaySettings,
    type GatewaySettings,
    type GatewaySettingsInput
} from "@/lib/polar/gateway/settings-shape";

export {
    CACHE_LIMITS,
    DEFAULT_GATEWAY_SETTINGS,
    GATEWAY_SETTINGS_KEY,
    OLLAMA_MODES,
    gatewaySettingsInput,
    gatewaySettingsSchema,
    parseGatewaySettings,
    type CacheSettings,
    type GatewaySettings,
    type GatewaySettingsInput,
    type OllamaMode
} from "@/lib/polar/gateway/settings-shape";

/** How long a read is trusted before the row is read again. */
const READ_MS = 10_000;
let memo: { at: number; value: GatewaySettings } | null = null;

export async function gatewaySettings(now = Date.now()): Promise<GatewaySettings> {
    if (memo && now - memo.at < READ_MS) return memo.value;
    let value = DEFAULT_GATEWAY_SETTINGS;
    try {
        value = parseGatewaySettings(await getSetting(GATEWAY_SETTINGS_KEY));
    } catch (error) {
        // Off is the safe reading: nothing is cached and nothing is opened.
        console.error("polar gateway: settings unreadable", error instanceof Error ? error.message : error);
    }
    memo = { at: now, value };
    return value;
}

/** Store the administrator's choice. */
export async function saveGatewaySettings(input: GatewaySettingsInput): Promise<GatewaySettings> {
    const next = gatewaySettingsSchema.parse(input);
    await setSetting(GATEWAY_SETTINGS_KEY, JSON.stringify(next));
    memo = { at: Date.now(), value: next };
    return next;
}

/** For tests: forget the memo. */
export function forgetGatewaySettings(): void {
    memo = null;
}
