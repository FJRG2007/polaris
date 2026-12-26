/** The figures a heatmap's scroll counts answer. Pure, so they can be asserted. */

export interface Reach {
    readonly percent: number;
    readonly views: number;
}

/** How far down the page the average view got, in percent. */
export function averageDepth(reach: readonly Reach[]): number {
    const total = reach[0]?.views ?? 0;
    if (total === 0 || reach.length < 2) return 0;
    const step = reach[1]!.percent - reach[0]!.percent;
    const sum = reach.slice(1).reduce((all, band) => all + band.views, 0);
    return Math.round((sum * step) / total);
}

/** The share of views, in percent, that got at least `percent` down the page. */
export function shareAt(reach: readonly Reach[], percent: number): number {
    const total = reach[0]?.views ?? 0;
    if (total === 0) return 0;
    let views = total;
    for (const band of reach) if (band.percent <= percent) views = band.views;
    return Math.round((views / total) * 100);
}

/** The deepest point at least half of the views reached, in percent. */
export function halfReach(reach: readonly Reach[]): number {
    const total = reach[0]?.views ?? 0;
    if (total === 0) return 0;
    return reach.reduce((deepest, band) => (band.views * 2 >= total ? Math.max(deepest, band.percent) : deepest), 0);
}
