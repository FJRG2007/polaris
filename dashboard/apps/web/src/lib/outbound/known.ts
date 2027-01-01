/**
 * What the outside names Polaris reaches by itself are for, and what stops when
 * one is cut off. Only the ones a fresh install contacts without anybody
 * connecting an account: every other name is there because somebody here
 * connected, typed or installed it.
 */

/** Purposes, each worded under `outbound.purposes` in the admin catalog. */
export const PURPOSES = {
    updates: ["github.com", "api.github.com", "githubusercontent.com", "ghcr.io"],
    images: ["docker.io", "docker.com", "quay.io", "gcr.io", "registry.k8s.io"],
    packages: ["npmjs.org"],
    passwords: ["pwnedpasswords.com"],
    location: ["db-ip.com", "ipwho.is", "geoip.starlinkisp.net", "ipify.org"],
    weather: ["open-meteo.com"],
    maps: ["openstreetmap.org", "tiles.maps.eox.at"],
    domains: ["data.iana.org", "dns.google", "cloudflare-dns.com", "dns.quad9.net"],
    attackers: ["check.torproject.org"],
    models: ["models.dev", "openrouter.ai"],
    speed: ["speed.cloudflare.com"],
    push: [
        "fcm.googleapis.com",
        "push.services.mozilla.com",
        "web.push.apple.com",
        "notify.windows.com"
    ]
} as const satisfies Record<string, readonly string[]>;

export type OutboundPurpose = keyof typeof PURPOSES;

/** What this name is for, or null for one somebody here brought in. */
export function purposeOf(host: string): OutboundPurpose | null {
    for (const [purpose, names] of Object.entries(PURPOSES))
        if (names.some((name) => host === name || host.endsWith(`.${name}`)))
            return purpose as OutboundPurpose;
    return null;
}
