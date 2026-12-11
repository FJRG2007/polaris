/**
 * The shape of the deployment's gateway options (`settings.ts`): their bounds,
 * the Ollama emulation's modes, the schema and its defaults. Apart from the
 * store so the administrator's screen can read them in the browser without
 * the database coming along.
 *
 * Client-safe.
 */

import { z } from "zod";

export const GATEWAY_SETTINGS_KEY = "polar.gateway";

/**
 * Who may reach the Ollama emulation (`/api/ollama`). Every mode that is on
 * still needs a Polaris API key or a URL token: `loopback` narrows that to
 * clients on this server's own loopback address, `key` lets them call from
 * anywhere. No mode answers without a credential - the dashboard cannot see
 * the connection's own peer, only the address a proxy says it forwarded, and
 * that is not proof enough to spend somebody's keys on.
 */
export const OLLAMA_MODES = ["off", "loopback", "key"] as const;
export type OllamaMode = (typeof OLLAMA_MODES)[number];

/** The cache's bounds: what an administrator may pick between. */
export const CACHE_LIMITS = {
    ttlSeconds: { min: 10, max: 7 * 24 * 3600 },
    maxEntries: { min: 10, max: 50_000 },
    maxMegabytes: { min: 1, max: 1024 },
    temperatureMax: { min: 0, max: 2 }
} as const;

const cacheSchema = z.object({
    enabled: z.boolean().default(false),
    ttlSeconds: z.number().int().min(CACHE_LIMITS.ttlSeconds.min).max(CACHE_LIMITS.ttlSeconds.max).default(3600),
    maxEntries: z.number().int().min(CACHE_LIMITS.maxEntries.min).max(CACHE_LIMITS.maxEntries.max).default(1000),
    maxMegabytes: z
        .number()
        .int()
        .min(CACHE_LIMITS.maxMegabytes.min)
        .max(CACHE_LIMITS.maxMegabytes.max)
        .default(64),
    /** Only a request asking for this temperature or less is cached: above it
     *  the client asked for variety, and a repeated answer is not what it wants. */
    temperatureMax: z
        .number()
        .min(CACHE_LIMITS.temperatureMax.min)
        .max(CACHE_LIMITS.temperatureMax.max)
        .default(0.3)
});

const ollamaSchema = z.object({ mode: z.enum(OLLAMA_MODES).default("off") });

export const gatewaySettingsSchema = z.object({
    cache: cacheSchema.default({}),
    ollama: ollamaSchema.default({})
});
export type GatewaySettings = z.infer<typeof gatewaySettingsSchema>;
export type CacheSettings = GatewaySettings["cache"];

export const DEFAULT_GATEWAY_SETTINGS: GatewaySettings = gatewaySettingsSchema.parse({});

/** What the administrator's form sends. */
export const gatewaySettingsInput = z.object({ cache: cacheSchema, ollama: ollamaSchema });
export type GatewaySettingsInput = z.infer<typeof gatewaySettingsInput>;

/** The stored row as settings; the defaults for anything absent or unreadable. Pure. */
export function parseGatewaySettings(raw: string | null): GatewaySettings {
    if (!raw) return DEFAULT_GATEWAY_SETTINGS;
    try {
        const parsed = gatewaySettingsSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : DEFAULT_GATEWAY_SETTINGS;
    } catch {
        return DEFAULT_GATEWAY_SETTINGS;
    }
}
