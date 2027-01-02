"use server";

/**
 * Domain-settings admin actions. Admin-gated: these change the URLs Polaris hands
 * out for shares and drop points, and hold the DuckDNS token. The token is
 * tri-state (a value sets it, blank keeps it); a separate action clears it.
 */

import { prisma } from "@polaris/db";
import { z } from "zod";
import { afterResponse } from "@/lib/after-response";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { recordAudit } from "@/lib/audit-service";
import { runScheduledJob } from "@/lib/cron/scheduler";
import { repairCallAddress } from "@/lib/chat/call-address-watch";
import { acmeEmailSchema } from "@/lib/tls/acme-contact";
import * as certificateOrders from "@/lib/tls/certificate-orders";
import { baseDomainSchema, duckSubdomainSchema, siteAddressSchema } from "@/lib/domain-fields";
import {
    ensureWildcardCertificate,
    wildcardCertView,
    type WildcardCertView
} from "@/lib/wildcard-cert-service";
import {
    acmeContactStatus,
    restartEdge,
    saveAcmeEmail,
    type AcmeContactStatus
} from "@/lib/tls/acme-edge";
import { setOwnerDomainPolicy, type OwnerDomainPolicy } from "@/lib/owner-domains";
import { lanSignInView, setLanSignIn, type LanSignInView } from "@/lib/lan-sign-in";
import {
    createAccessLink,
    publicIpAccessView,
    revokeAccessLink,
    setPublicIpKept,
    setPublicIpPolicy,
    type PublicIpAccessView
} from "@/lib/public-ip-access";
import { publicIpv4Host } from "@/lib/public-ip-access-token";
import { createAccessLinkSchema, publicIpPolicySchema } from "@/lib/public-ip-policy";
import { syncDashboardRoute } from "@/lib/domain-edge";
import { addressFollowView, type AddressFollowView } from "@/lib/domain-address-sync";
import {
    backupView,
    freeRelayPorts,
    recheckRelay,
    configSchema as backupConfigSchema,
    saveConfig as saveBackupConfig,
    updateRelayEdge,
    type BackupView,
    type RelayRepairFailure
} from "@/lib/backup-access/service";
import { checkedAddresses, removeAddress, type CheckedAddress } from "@/lib/address-health";
import {
    getHostPortRanges,
    getPortBlocks,
    getPortPolicy,
    setHostPortRanges,
    setPortBlock,
    setPortPolicy
} from "@/lib/apps/port-block-store";
import { provisionHostnameDns } from "@/lib/domain-dns";
import { apiHostStatus, type ApiHostStatus } from "@/lib/api-host-status";
import {
    clearDuckdnsToken,
    getDomainConfig,
    setApiDomain,
    setDomainConfig,
    setExtraDomains,
    syncDuckDns,
    type DomainConfig
} from "@/lib/domain-service";
import {
    parseBlockInput,
    parseRangesInput,
    portPolicySchema,
    type PortBlock,
    type PortBlocks,
    type PortPolicy,
    type PortRanges,
    type PortProtocol
} from "@/lib/apps/port-block";
import {
    detectPlacement,
    detectPublicIp,
    getNetworkStatus,
    setNetworkConfig,
    MODES,
    type NetworkMode,
    type NetworkStatus
} from "@/lib/network-service";

/**
 * The four settings this page edits, and nothing else. `setDomainConfig` also writes the
 * deploy base and the stored public IP, which every auto hostname is built from - an
 * action is reachable with any payload, so parsing is what keeps those two out of its
 * reach and what stops a non-string reaching `.trim()` as a 500.
 */
const domainsSchema = z.object({
    appDomain: siteAddressSchema.optional(),
    sharingDomain: siteAddressSchema.optional(),
    duckdnsSubdomain: duckSubdomainSchema.optional(),
    duckdnsToken: z.string().optional()
});

/**
 * Save whichever domain settings were passed. Partial on purpose: the page saves the
 * app/sharing pair and the DuckDNS pair from separate panels, and a call that carried
 * the whole shape would have each one write back its stale copy of the other's fields.
 *
 * Typed from the schema as well as parsed against it: every field being optional means
 * a mistyped key is stripped in silence, so a caller that sends `duckdnsTokn` would be
 * told the settings were saved while the token never reached the database.
 */
export async function saveDomainsAction(
    input: z.input<typeof domainsSchema>
): Promise<{ config: DomainConfig }> {
    const user = await requireAdmin();
    const parsed = domainsSchema.safeParse(input);
    if (!parsed.success)
        throw new Error((await getTranslations("admin"))("domains.errors.invalidSettings"));
    await setDomainConfig(parsed.data);
    await recordAudit({
        actorId: user.id,
        action: "domains.configure",
        targetType: "setting",
        targetId: "domains"
    });
    revalidatePath("/admin/domains");
    return { config: await getDomainConfig() };
}

/** At most this many names in one save, so a pasted document cannot become a router
 *  rule. The service caps the stored list as well; this only keeps the payload sane. */
const extraDomainsSchema = z.array(z.string().max(253)).max(64);

/**
 * Replace the extra hostnames the dashboard answers on. The list is saved whole
 * rather than one entry at a time: it is stored as one value and published to the
 * edge as one rule, so a per-entry action would only be two round trips to the same
 * write. Anything that is not a public hostname is dropped by the service, and what
 * it stored comes back - so the page shows what is in force, not what was typed.
 */
export async function saveExtraDomainsAction(input: unknown): Promise<{ config: DomainConfig }> {
    const user = await requireAdmin();
    const parsed = extraDomainsSchema.safeParse(input);
    if (!parsed.success)
        throw new Error((await getTranslations("admin"))("domains.errors.invalidList"));
    await setExtraDomains(parsed.data);
    await recordAudit({
        actorId: user.id,
        action: "domains.configure",
        targetType: "setting",
        targetId: "domains"
    });
    revalidatePath("/admin/domains");
    return { config: await getDomainConfig() };
}

/** Where the developer API's own hostname stands: the name, the record it needs,
 *  and whether the public resolvers answer it with this server yet. */
export async function apiHostStatusAction(): Promise<ApiHostStatus> {
    await requireAdmin();
    return apiHostStatus();
}

/** What became of the record when a hostname was saved, in the words the card uses. */
export type ApiHostRecord = "created" | "unchanged" | "conflict" | "manual" | null;

const apiDomainSchema = z.object({ host: z.string().max(253) });

/**
 * Give the developer API a hostname of its own, or remove it (an empty value), and
 * publish it to the edge. With a Cloudflare token connected the record is created
 * too - never over one that already points elsewhere, which is reported instead.
 */
export async function saveApiDomainAction(
    input: unknown
): Promise<{ status: ApiHostStatus; record: ApiHostRecord } | { error: string }> {
    const user = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = apiDomainSchema.safeParse(input);
    if (!parsed.success) return { error: t("domains.api.invalid") };
    const saved = await setApiDomain(parsed.data.host);
    if (!saved.ok) return { error: t(saved.reason === "taken" ? "domains.api.taken" : "domains.api.invalid") };
    await recordAudit({
        actorId: user.id,
        action: "domains.configure",
        targetType: "setting",
        targetId: "domains.api"
    });
    const record = saved.host ? (await provisionHostnameDns(saved.host)).status : null;
    revalidatePath("/admin/domains");
    revalidatePath("/account/api-keys/reference");
    return { status: await apiHostStatus(), record };
}

/** The deployment's addresses with the last health sweep's result. */
export async function deploymentAddressesAction(): Promise<CheckedAddress[]> {
    await requireAdmin();
    return checkedAddresses();
}

/** What went wrong when an address could not be taken off the list, in the words the
 *  page shows. Each case is a different thing to do next, so none of them is "failed". */
const REMOVAL_ERRORS = {
    unknown: "domains.removal.unknown",
    "built-in": "domains.removal.builtIn",
    managed: "domains.removal.managed"
} as const;

/**
 * Stop listing an address: tear a tunnel down, or clear a configured domain from
 * wherever it was set. Admin-only - both change where Polaris answers. Returns the
 * list as it now stands, so a page never has to predict what the removal left.
 */
export async function removeAddressAction(
    host: unknown
): Promise<{ addresses: CheckedAddress[]; error?: string }> {
    const user = await requireAdmin();
    const t = await getTranslations("admin");
    if (typeof host !== "string" || !host.trim()) {
        return { addresses: await checkedAddresses(), error: t("domains.removal.noAddress") };
    }
    const result = await removeAddress(host);
    if (result === "removed") {
        await recordAudit({
            actorId: user.id,
            action: "domains.remove",
            targetType: "setting",
            targetId: host
        });
        revalidatePath("/admin/domains");
    }
    return {
        addresses: await checkedAddresses(),
        error: result === "removed" ? undefined : t(REMOVAL_ERRORS[result])
    };
}

/**
 * Whether accounts and organizations may bring domains of their own, and how
 * many.
 *
 * Admin-gated like everything else on this page, and for a sharper reason than
 * most: turning it on means strangers with accounts can point domains at this box
 * and have Polaris ask Let's Encrypt to certify hostnames under them. Whoever runs
 * the instance decides that, and nobody else can.
 */
export async function saveOwnerDomainPolicyAction(
    input: unknown
): Promise<{ policy?: OwnerDomainPolicy; error?: string }> {
    const user = await requireAdmin();
    try {
        const policy = await setOwnerDomainPolicy(input);
        await recordAudit({
            actorId: user.id,
            action: "domain.owner.policy",
            targetType: "setting",
            metadata: { mode: policy.mode, maxPerOwner: policy.maxPerOwner }
        });
        revalidatePath("/admin/domains");
        return { policy };
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? caught.message
                    : (await getTranslations("admin"))("domains.errors.couldNotSave")
        };
    }
}

/** Allow or stop signing in on this machine's private address. Audited. */
export async function setLanSignInAction(
    input: unknown
): Promise<{ view?: LanSignInView; error?: string }> {
    const user = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = z.boolean().safeParse(input);
    if (!parsed.success) return { error: t("domains.errors.couldNotSave") };
    try {
        await setLanSignIn(parsed.data);
    } catch (caught) {
        console.error("[domains] saving LAN sign-in failed", caught);
        return { error: t("domains.errors.couldNotSave") };
    }
    await recordAudit({
        actorId: user.id,
        action: "auth.lan-sign-in",
        targetType: "setting",
        metadata: { enabled: parsed.data }
    });
    revalidatePath("/admin/domains");
    return { view: await lanSignInView() };
}

/** Keep the server's public address open beside a domain, or let the domain close it. Audited. */
export async function setPublicIpKeptAction(
    input: unknown
): Promise<{ view?: PublicIpAccessView; error?: string }> {
    const user = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = z.boolean().safeParse(input);
    if (!parsed.success) return { error: t("domains.errors.couldNotSave") };
    try {
        await setPublicIpKept(parsed.data);
        // The edge closes or reopens the address from the dashboard's own route file.
        await syncDashboardRoute();
    } catch (caught) {
        console.error("[domains] saving public address access failed", caught);
        return { error: t("domains.errors.couldNotSave") };
    }
    await recordAudit({
        actorId: user.id,
        action: "auth.public-ip-keep",
        targetType: "setting",
        metadata: { keep: parsed.data }
    });
    revalidatePath("/admin/domains");
    return { view: await publicIpAccessView() };
}

/**
 * How game ports are handed out and how the router is asked to open them.
 *
 * The blocks are part of the same save because they are the same decision: the
 * range policy is only worth anything if the ports Polaris allocates are inside
 * the range the operator forwarded, and the allocator reads these blocks whichever
 * policy is set. Ranges arrive as they are typed ("25565-25664") and are parsed by
 * the same helper the form validates with, so the field cannot accept something
 * the write then refuses.
 */
const portPolicyInputSchema = z.object({
    policy: portPolicySchema,
    tcp: z.string().optional(),
    udp: z.string().optional()
});

export async function savePortPolicyAction(
    input: z.input<typeof portPolicyInputSchema>
): Promise<{ policy?: PortPolicy; blocks?: PortBlocks; error?: string }> {
    const user = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = portPolicyInputSchema.safeParse(input);
    if (!parsed.success) return { error: t("domainsPorts.errors.invalid") };
    const blocks: Partial<Record<PortProtocol, PortBlock>> = {};
    for (const protocol of ["tcp", "udp"] as const) {
        const text = parsed.data[protocol];
        if (text === undefined) continue;
        const block = parseBlockInput(text);
        if (!block) {
            return { error: t("domainsPorts.errors.range", { protocol: protocol.toUpperCase() }) };
        }
        blocks[protocol] = block;
    }
    try {
        await setPortPolicy(parsed.data.policy);
        for (const [protocol, block] of Object.entries(blocks)) {
            await setPortBlock(protocol as PortProtocol, block);
        }
    } catch (caught) {
        return {
            error:
                caught instanceof Error
                    ? caught.message
                    : (await getTranslations("admin"))("domains.errors.couldNotSave")
        };
    }
    await recordAudit({
        actorId: user.id,
        action: "network.ports",
        targetType: "setting",
        targetId: "ports",
        metadata: { policy: parsed.data.policy, ...blocks }
    });
    revalidatePath("/admin/domains");
    return { policy: await getPortPolicy(), blocks: await getPortBlocks() };
}

/** One host's own port ranges, typed as lists ("25565-25664, 30000-30999"), or a
 *  reset back to the shared block. Parsed by the helper the form validates with. */
const hostRangesInputSchema = z.object({
    targetId: z.string().uuid(),
    reset: z.boolean().optional(),
    tcp: z.string().max(400).optional(),
    udp: z.string().max(400).optional()
});

/** The ranges a host uses now: its own, or null when it follows the shared block. */
export async function readHostPortRangesAction(
    targetId: string
): Promise<{ ranges?: PortRanges | null; error?: string }> {
    await requireAdmin();
    const parsed = z.string().uuid().safeParse(targetId);
    if (!parsed.success) return { error: (await getTranslations("admin"))("domainsPorts.errors.invalid") };
    if (!(await prisma.deployTarget.findUnique({ where: { id: parsed.data }, select: { id: true } }))) {
        return { error: (await getTranslations("admin"))("domainsPorts.hosts.missing") };
    }
    return { ranges: await getHostPortRanges(parsed.data) };
}

export async function saveHostPortRangesAction(
    input: z.input<typeof hostRangesInputSchema>
): Promise<{ ranges?: PortRanges | null; error?: string }> {
    const user = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = hostRangesInputSchema.safeParse(input);
    if (!parsed.success) return { error: t("domainsPorts.errors.invalid") };
    const { targetId, reset } = parsed.data;
    if (!(await prisma.deployTarget.findUnique({ where: { id: targetId }, select: { id: true } }))) {
        return { error: t("domainsPorts.hosts.missing") };
    }
    let ranges: PortRanges | null = null;
    if (!reset) {
        const tcp = parseRangesInput(parsed.data.tcp ?? "");
        const udp = parseRangesInput(parsed.data.udp ?? "");
        if (!tcp) return { error: t("domainsPorts.hosts.invalid", { protocol: "TCP" }) };
        if (!udp) return { error: t("domainsPorts.hosts.invalid", { protocol: "UDP" }) };
        ranges = { tcp, udp };
    }
    await setHostPortRanges(targetId, ranges);
    await recordAudit({
        actorId: user.id,
        action: "network.ports.host",
        targetType: "deployTarget",
        targetId,
        metadata: { ranges }
    });
    return { ranges: await getHostPortRanges(targetId) };
}

export async function clearDuckdnsTokenAction(): Promise<{ config: DomainConfig }> {
    await requireAdmin();
    await clearDuckdnsToken();
    revalidatePath("/admin/domains");
    return { config: await getDomainConfig() };
}

export async function syncDuckDnsAction(): Promise<{ ok: boolean; detail: string }> {
    await requireAdmin();
    return syncDuckDns();
}

/** Current network topology + exposure mode. Re-detecting refreshes the public IP
 *  and the hosting classification with it - a box that moved networks would keep
 *  reporting the old placement otherwise, and this button is the only way to force it. */
export async function networkStatusAction(redetect = false): Promise<NetworkStatus> {
    await requireAdmin();
    if (redetect) {
        await detectPublicIp(true);
        await detectPlacement(true);
    }
    return getNetworkStatus();
}

/**
 * The exposure mode is checked again downstream, but the wildcard domain is not: it is
 * stored as given and then interpolated into the hostnames Polaris mints and asks
 * Let's Encrypt to certify, so a non-string reaching `.trim()` is a 500 and a
 * kilobyte-long one is a certificate request nobody can explain.
 */
const networkSchema = z.object({
    mode: z.enum(MODES as [NetworkMode, ...NetworkMode[]]).optional(),
    wildcardDomain: baseDomainSchema.optional()
});

export async function saveNetworkConfigAction(
    input: z.input<typeof networkSchema>
): Promise<NetworkStatus> {
    const user = await requireAdmin();
    const parsed = networkSchema.safeParse(input);
    if (!parsed.success)
        throw new Error((await getTranslations("admin"))("domains.errors.invalidNetwork"));
    await setNetworkConfig(parsed.data);
    await recordAudit({
        actorId: user.id,
        action: "network.configure",
        targetType: "setting",
        targetId: "network"
    });
    revalidatePath("/admin/domains");
    return getNetworkStatus();
}

/**
 * Make the call server ask for this network's address again.
 *
 * Polaris does this by itself when it notices the address has moved - see
 * `call-address-watch` - and this is the button for the minutes before it
 * notices. Somebody who has just watched a call go quiet should not have to wait
 * out a ten-minute timer to find out whether that is the reason, and pressing it
 * either fixes the calls or rules the whole theory out.
 */
export async function repairCallAddressAction(): Promise<{ ok: boolean; message: string }> {
    const user = await requireAdmin();
    const result = await repairCallAddress();
    await recordAudit({
        actorId: user.id,
        action: "calls.address.repair",
        targetType: "setting",
        targetId: "chat.calls",
        metadata: { ok: result.ok }
    });
    revalidatePath("/admin/domains");
    return result;
}

/** How long after answering the edge is restarted: long enough for the answer to
 *  leave through the edge that is about to stop. */
const EDGE_RESTART_DELAY_MS = 1_500;

/**
 * Restart the edge once this request has been answered. Restarting it before would
 * cut the connection the answer travels back on, and the page would report a save
 * that worked as a failure.
 */
function restartEdgeAfterAnswer(): void {
    afterResponse(async () => {
        await new Promise((resolve) => setTimeout(resolve, EDGE_RESTART_DELAY_MS));
        await restartEdge().catch((error) =>
            console.error("polaris: could not restart the edge:", error)
        );
    });
}

/**
 * Keep the certificate contact address, and have the edge pick it up.
 *
 * `restarting` says the edge is being restarted after this answer, which is what the
 * card tells the reader: every page, this one included, stops answering for the
 * second or two that takes.
 */
export async function saveAcmeEmailAction(
    input: unknown
): Promise<{ status: AcmeContactStatus; restarting: boolean } | { error: string }> {
    const user = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = acmeEmailSchema.safeParse(input);
    if (!parsed.success) {
        const reason = parsed.error.issues[0]?.message === "reserved" ? "reserved" : "invalid";
        return { error: t(`domains.acme.errors.${reason}`) };
    }
    try {
        await saveAcmeEmail(parsed.data);
    } catch (error) {
        console.error("polaris: could not save the certificate contact:", error);
        return { error: t("domains.acme.errors.saveFailed") };
    }
    await recordAudit({
        actorId: user.id,
        action: "domains.configure",
        targetType: "setting",
        targetId: "edge.acmeEmail"
    });
    const status = await acmeContactStatus();
    const restarting = status.canRestart && status.edge === "pending";
    if (restarting) restartEdgeAfterAnswer();
    return { status, restarting };
}

/** Restart the edge so it reads the address it has not yet. */
export async function restartEdgeAction(): Promise<{ restarting: boolean }> {
    const user = await requireAdmin();
    const status = await acmeContactStatus();
    if (!status.canRestart) return { restarting: false };
    await recordAudit({
        actorId: user.id,
        action: "domains.restartEdge",
        targetType: "setting",
        targetId: "edge.acmeEmail"
    });
    restartEdgeAfterAnswer();
    return { restarting: true };
}

/** Order the deploy addresses' wildcard certificate now instead of on the daily pass,
 *  and answer with what the card should show after it. */
export async function issueWildcardCertificateAction(): Promise<WildcardCertView> {
    const user = await requireAdmin();
    await recordAudit({
        actorId: user.id,
        action: "domains.issueWildcardCertificate",
        targetType: "setting",
        targetId: "tls.wildcard"
    });
    await ensureWildcardCertificate();
    return wildcardCertView();
}

/** The history of wildcard certificates, a page at a time. */
export async function certificateOrdersAction(
    input: unknown
): Promise<Awaited<ReturnType<typeof certificateOrders.listCertificateOrders>>> {
    await requireAdmin();
    return certificateOrders.listCertificateOrders(certificateOrders.ordersPageSchema.parse(input));
}

/**
 * Check the public address now instead of on the next pass. Through the scheduler,
 * so a pass already running is not doubled; the card reads what it found.
 */
export async function checkPublicAddressAction(): Promise<AddressFollowView> {
    await requireAdmin();
    await runScheduledJob("public-ip-follow");
    return addressFollowView();
}

/** What a repair on the relay server came to: the card as it stands, and why not. */
interface RelayRepair {
    readonly view: BackupView;
    readonly failure: RelayRepairFailure | null;
}

async function repairRelayServer(
    actorId: string,
    repair: () => Promise<RelayRepairFailure | null>,
    action: string
): Promise<RelayRepair> {
    const failure = await repair();
    if (failure) return { view: await backupView(), failure };
    await recordAudit({
        actorId,
        action,
        targetType: "setting",
        targetId: "backup-access"
    }).catch(() => undefined);
    await runScheduledJob("backup-access");
    return { view: await backupView(), failure };
}

export async function freeRelayPortsAction(): Promise<RelayRepair> {
    const actor = await requireAdmin();
    return repairRelayServer(actor.id, freeRelayPorts, "domains.backup-access.free-ports");
}

export async function updateRelayEdgeAction(): Promise<RelayRepair> {
    const actor = await requireAdmin();
    return repairRelayServer(actor.id, updateRelayEdge, "domains.backup-access.update-edge");
}

/**
 * Look at the relay now and show what it found. Not a pass: a button pressed over
 * and over must not stand in for the minutes a flip is supposed to wait.
 */
export async function recheckBackupAccessAction(): Promise<BackupView> {
    await requireAdmin();
    await recheckRelay();
    return backupView();
}

/**
 * Save the backup access choices and run a pass now, so the path comes up and the
 * card shows what it found. Through the scheduler, so a pass already running is
 * not doubled.
 */
export async function saveBackupAccessAction(input: unknown): Promise<BackupView> {
    const actor = await requireAdmin();
    const config = backupConfigSchema.parse(input);
    await saveBackupConfig(config);
    await recordAudit({
        actorId: actor.id,
        action: "domains.backup-access",
        targetType: "setting",
        targetId: "backup-access"
    }).catch(() => undefined);
    await runScheduledJob("backup-access");
    return backupView();
}
/**
 * Who the public address answers to: the access link only, everybody, or the
 * clients the rules allow (lib/public-ip-policy). The edge follows from the
 * dashboard's own route files, so the change reaches an existing install with no
 * other step. Audited.
 */
export async function setPublicIpPolicyAction(
    input: unknown
): Promise<{ view?: PublicIpAccessView; error?: string; }> {
    const user = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = publicIpPolicySchema.safeParse(input);
    if (!parsed.success) {
        const onRules = parsed.error.issues.some((issue) => issue.path[0] === "rules");
        return { error: onRules ? t("domains.publicIp.rules.needOne") : t("domains.errors.couldNotSave") };
    }
    try {
        await setPublicIpPolicy(parsed.data);
        await syncDashboardRoute();
    } catch (caught) {
        console.error("[domains] saving the public address policy failed", caught);
        return { error: t("domains.errors.couldNotSave") };
    }
    await recordAudit({
        actorId: user.id,
        action: "auth.public-ip-policy",
        targetType: "setting",
        metadata: {
            mode: parsed.data.mode,
            cidrs: parsed.data.rules.allowedCidrs.length,
            countries: parsed.data.rules.allowedCountries.length,
            continents: parsed.data.rules.allowedContinents.length,
            clients: parsed.data.rules.allowedUserAgents.length + parsed.data.rules.deniedUserAgents.length
        }
    });
    revalidatePath("/admin/domains");
    return { view: await publicIpAccessView() };
}

/**
 * A new access link for the public address, shown once. The address is the one
 * this page is open on when that is the public address, else the one detected
 * for this server; the local CA's fingerprint rides along for the apps. Audited.
 */
export async function createAccessLinkAction(
    input: unknown
): Promise<{ url?: string; view?: PublicIpAccessView; error?: string; }> {
    const user = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = createAccessLinkSchema.safeParse(input);
    if (!parsed.success) return { error: t("domains.errors.couldNotSave") };
    const [{ clientHost }, { localCaFingerprints }] = await Promise.all([
        import("@/lib/request-context"),
        import("@/lib/local-ca-service")
    ]);
    const address =
        publicIpv4Host(await clientHost())?.replace(/:\d+$/, "") ??
        (await detectPublicIp().catch(() => null));
    if (!address || !publicIpv4Host(address)) return { error: t("domains.publicIp.links.noAddress") };
    try {
        const [ca] = await localCaFingerprints().catch(() => []);
        const created = await createAccessLink({
            address,
            label: parsed.data.label,
            hours: parsed.data.hours,
            createdBy: user.id,
            ca: ca ?? null
        });
        await recordAudit({
            actorId: user.id,
            action: "auth.public-ip-link-create",
            targetType: "setting",
            metadata: { id: created.link.id, hours: parsed.data.hours }
        });
        revalidatePath("/admin/domains");
        return { url: created.url, view: await publicIpAccessView() };
    } catch (caught) {
        console.error("[domains] creating an access link failed", caught instanceof Error ? caught.message : caught);
        return { error: t("domains.errors.couldNotSave") };
    }
}

/** Revoke an access link, and with it every device it let in. Audited. */
export async function revokeAccessLinkAction(
    input: unknown
): Promise<{ view?: PublicIpAccessView; error?: string; }> {
    const user = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = z.string().trim().regex(/^[A-Za-z0-9_-]{8,32}$/).safeParse(input);
    if (!parsed.success) return { error: t("domains.errors.couldNotSave") };
    if (!(await revokeAccessLink(parsed.data))) return { error: t("domains.publicIp.links.gone") };
    await recordAudit({
        actorId: user.id,
        action: "auth.public-ip-link-revoke",
        targetType: "setting",
        metadata: { id: parsed.data }
    });
    revalidatePath("/admin/domains");
    return { view: await publicIpAccessView() };
}
