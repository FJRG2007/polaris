/**
 * The DNS hosts, besides Cloudflare, whose records Polaris can write: what each one
 * asks for and where it is created. Plain data, so a form reads it too.
 *
 * The ids are the ones `lib/dns-provider.ts` recognizes a domain's nameservers by.
 */

export const DNS_HOST_IDS = ["digitalocean", "hetzner", "porkbun", "route53", "vercel"] as const;
export type DnsHostId = (typeof DNS_HOST_IDS)[number];

export interface DnsHost {
    readonly id: DnsHostId;
    readonly name: string;
    /** Whether it gives a key and its secret, or one token. */
    readonly pair: boolean;
    /** Where the credential is created. */
    readonly keysUrl: string;
}

export const DNS_HOSTS: readonly DnsHost[] = [
    {
        id: "digitalocean",
        name: "DigitalOcean", // i18n-ignore brand name
        pair: false,
        keysUrl: "https://cloud.digitalocean.com/account/api/tokens"
    },
    {
        id: "hetzner",
        name: "Hetzner", // i18n-ignore brand name
        pair: false,
        keysUrl: "https://console.hetzner.cloud/projects"
    },
    {
        id: "porkbun",
        name: "Porkbun", // i18n-ignore brand name
        pair: true,
        keysUrl: "https://porkbun.com/account/api"
    },
    {
        id: "route53",
        name: "AWS Route 53", // i18n-ignore brand name
        pair: true,
        keysUrl: "https://console.aws.amazon.com/iam/home#/users"
    },
    {
        id: "vercel",
        name: "Vercel", // i18n-ignore brand name
        pair: false,
        keysUrl: "https://vercel.com/account/settings/tokens"
    }
];

export function dnsHost(id: string | null | undefined): DnsHost | null {
    return DNS_HOSTS.find((host) => host.id === id) ?? null;
}
