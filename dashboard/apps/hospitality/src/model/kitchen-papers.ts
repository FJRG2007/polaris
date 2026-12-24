/**
 * Split printing: how one firing's lines become papers on the venue's
 * printers. Each station's lines are routed to it by the menu (category, or
 * the item's own station); this decides the papers. Pure.
 */

/**
 * The papers one firing prints: per printer, the stations whose lines go on
 * one paper. Apart (the default), each station is a paper of its own on its
 * printer and on each of its copies' printers - two stations on one printer
 * are two papers, so drinks and food can be torn apart. Combined, every
 * station on a printer shares one paper there.
 */
export function kitchenPapers(stationsWithLines: readonly string[], stations: Record<string, string>, copies: Record<string, string[]>, combine: boolean): { printerId: string; stations: string[] }[] {
    const papers: { printerId: string; stations: string[] }[] = [];
    for (const station of stationsWithLines) {
        const first = stations[station];
        // Copies follow the station's own printer: a station printing nowhere prints no copy either.
        if (!first) continue;
        const targets = [first, ...(copies[station] ?? [])].filter((id, index, all) => all.indexOf(id) === index);
        for (const printerId of targets) {
            const shared = combine ? papers.find((p) => p.printerId === printerId) : undefined;
            if (shared) shared.stations.push(station);
            else papers.push({ printerId, stations: [station] });
        }
    }
    return papers;
}
