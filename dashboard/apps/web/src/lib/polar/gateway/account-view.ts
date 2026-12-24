/**
 * What Account > API keys shows about Polar: the client profiles and URL tokens
 * of one person, and the models a profile may pin. Null when the person cannot
 * use Polar, so the screens leave the section out instead of offering it.
 */

import { polarAccessFor } from "@/lib/polar/access";
import { polarModelOptions } from "@/lib/polar/models";
import { gatewayView, type GatewayView } from "@/lib/polar/gateway/profiles";

export interface PolarKeyAccess {
    view: GatewayView;
    /** The model ids a profile may pin, at most a thousand. */
    models: string[];
}

export async function polarKeyAccess(userId: string): Promise<PolarKeyAccess | null> {
    const access = await polarAccessFor(userId);
    if (!access.use) return null;
    const [view, providers] = await Promise.all([
        gatewayView(userId),
        polarModelOptions(userId, access).catch(() => [])
    ]);
    const models = providers
        .flatMap((provider) => provider.models.map((option) => `${option.provider}/${option.model}`))
        .slice(0, 1000);
    return { view, models };
}
