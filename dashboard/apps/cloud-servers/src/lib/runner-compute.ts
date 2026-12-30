/**
 * One-job runner machines at the connected cloud accounts, for Runners.
 *
 * The same accounts, stored credentials and adapters as the servers created from
 * this app; nothing here keeps a second copy of any of them. A runner machine is
 * not a Polaris server: it is never enrolled and has no row of its own here.
 *
 * Renting is held to the accounts the person may use. Reading and destroying are
 * not: a machine that is running has to be removable after its owner stopped
 * managing the organization it was rented for.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { ProviderError } from "./http";
import { host } from "@polaris/app-host";
import { adapterFor } from "./providers";
import { listAccounts } from "./service";
import { cheapestSize } from "@polaris/core";
import type { AppHostTypes } from "@polaris/app-host";
import { PROVIDER_NAMES, type ProviderAdapter, type ProviderId, type SizeChoice } from "./providers/types";

type RunnerCompute = AppHostTypes["RunnerCompute"];

/** AWS lists hundreds of types a page at a time and prices them one call each,
 *  so the automatic choice walks its general-purpose burstable family. */
const AWS_SIZES: readonly SizeChoice[] = (
    [
        ["t3.medium", 2, 4],
        ["t3.large", 2, 8],
        ["t3.xlarge", 4, 16],
        ["t3.2xlarge", 8, 32]
    ] as const
).map(([id, cpus, memoryGb]) => ({
    id,
    label: `${id} (${cpus} vCPU, ${memoryGb} GB RAM)`,
    cpus,
    memoryGb,
    priceHourly: null,
    priceMonthly: null,
    currency: null
}));

async function adapterOf(accountId: string): Promise<{ adapter: ProviderAdapter; provider: ProviderId }> {
    const account = await prisma.cloudAccount.findUnique({
        where: { id: accountId },
        select: { provider: true, encryptedSecret: true, secretNonce: true, secretKeyId: true }
    });
    if (!account) throw new ProviderError("That cloud account is no longer connected.", 401);
    const secret = await host.cloudServersHost.openCloudSecret(account);
    if (!secret) throw new ProviderError("The account has to be connected again.", 401);
    const provider = account.provider as ProviderId;
    return { adapter: await adapterFor(provider, secret), provider };
}

/** The published hourly price, from the size itself or the provider's price
 *  list. Null where the provider publishes none. */
async function hourly(
    adapter: ProviderAdapter,
    region: string,
    size: SizeChoice
): Promise<{ price: number | null; currency: string | null }> {
    const read =
        size.priceHourly !== null || size.priceMonthly !== null
            ? size
            : await adapter.monthlyCost(region, size.id).catch(() => null);
    // 672 hours is the month the providers that quote one bill against.
    const price = read?.priceHourly ?? (read?.priceMonthly ? read.priceMonthly / 672 : null);
    return { price, currency: price === null ? null : (read?.currency ?? null) };
}

async function mayRent(userId: string, accountId: string): Promise<void> {
    if (!(await listAccounts(userId)).some((account) => account.id === accountId)) {
        throw new ProviderError("That cloud account is no longer yours to use.", 401);
    }
}

export const runnerCompute: RunnerCompute = {
    async accounts(userId) {
        return (await listAccounts(userId)).map((account) => ({
            id: account.id,
            service: PROVIDER_NAMES[account.provider],
            name: account.name
        }));
    },

    async options(userId, accountId, region) {
        await mayRent(userId, accountId);
        const { adapter, provider } = await adapterOf(accountId);
        if (!region) return { regions: await adapter.listRegions(), sizes: [] };
        const sizes = provider === "aws" ? AWS_SIZES : await adapter.listSizes(region);
        return { regions: [], sizes: sizes.filter((size) => !size.arm) };
    },

    async create(userId, accountId, spec) {
        await mayRent(userId, accountId);
        const { adapter, provider } = await adapterOf(accountId);
        const sizes = provider === "aws" ? AWS_SIZES : await adapter.listSizes(spec.region);
        const size = spec.size
            ? (sizes.find((entry) => entry.id === spec.size) ?? {
                  id: spec.size,
                  label: spec.size,
                  priceHourly: null,
                  priceMonthly: null,
                  currency: null
              })
            : cheapestSize(sizes, spec.minimum);
        if (!size) throw new ProviderError("No machine size there is large enough for this pool.", null);
        const { price, currency } = await hourly(adapter, spec.region, size);
        // Asked before anything is rented: the caller refuses what its cap cannot take.
        spec.admit(price);
        const images = await adapter.listImages(spec.region);
        const image = images.find((entry) => /24[.-]04/.test(`${entry.id} ${entry.label}`)) ?? images[0];
        if (!image) throw new ProviderError("No Ubuntu or Debian image is offered there.", null);
        const machine = await adapter.create({
            name: spec.name,
            region: spec.region,
            size: size.id,
            image: image.id,
            userData: spec.userData,
            tag: spec.tag
        });
        return { id: machine.providerId, priceHourly: price, currency };
    },

    async status(accountId, ref) {
        const { adapter } = await adapterOf(accountId);
        const machine = await adapter.get({ providerId: ref.id, region: ref.region });
        return machine?.status ?? null;
    },

    async destroy(accountId, ref) {
        const { adapter } = await adapterOf(accountId);
        try {
            await adapter.destroy({ providerId: ref.id, region: ref.region });
        } catch (caught) {
            // Already gone is the state that was asked for.
            const gone =
                caught instanceof ProviderError &&
                (caught.status === 404 || /InvalidInstanceID\.NotFound/.test(caught.message));
            if (!gone) throw caught;
        }
    },

    async list(accountId, tag, regions) {
        const { adapter } = await adapterOf(accountId);
        const machines = await adapter.listTagged(tag, regions);
        return machines.map((machine) => ({
            id: machine.providerId,
            name: machine.name,
            region: machine.region
        }));
    }
};
