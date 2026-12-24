/**
 * One dish made at several stations. A product's option can go to a station of
 * its own (the fries of a burger at the fryer): its line is tied to the
 * dish's by `setOf`, so each station sees only its part, with the dish's name
 * beside it. The dish is ready when every station holding a part has bumped
 * it - Toast's "assembly line", the pass's job - so the pass offers it to the
 * runner whole, never the patty alone.
 *
 * A set menu's dishes are tied to their menu the same way, but the menu's line
 * never goes to a station and its dishes go out one by one, so only a tie to a
 * line that is itself at a station makes an assembly. A dish with no option at
 * another station is no assembly at all: everything reads as it did.
 *
 * Pure: the pass and the kitchen mark read it, and a test asserts it.
 */

export interface AssemblyLine {
    readonly id: string;
    /** The dish this line is a part of; null for a line on its own. */
    readonly setOf: string | null;
    readonly status: string;
    readonly station: string;
}

export interface Assembly {
    /** The dish's own line. */
    readonly root: string;
    /** Its line and every part, the dish's own first. */
    readonly parts: string[];
    /** Every part is ready (or already taken out). */
    readonly ready: boolean;
    /** The stations whose part is not ready yet, each once. */
    readonly waiting: string[];
}

/** A line at a station or past it: the only kind a dish's own line can be to anchor an assembly. */
const AT_STATION = ["sent", "ready", "served"];
/** Parts counted: anything that is going to be made. A voided part is no longer part of the dish. */
const COUNTED = ["pending", "sent", "ready", "served"];
const DONE = ["ready", "served"];

/** The dishes made at more than one station among `lines`, each once. */
export function assemblies(lines: readonly AssemblyLine[]): Assembly[] {
    const byId = new Map(lines.map((l) => [l.id, l]));
    const children = new Map<string, AssemblyLine[]>();
    for (const line of lines) {
        const root = line.setOf ? byId.get(line.setOf) : undefined;
        if (!root || !AT_STATION.includes(root.status) || !COUNTED.includes(line.status)) continue;
        children.set(root.id, [...(children.get(root.id) ?? []), line]);
    }
    return [...children.entries()].map(([root, rest]) => {
        const parts = [byId.get(root)!, ...rest];
        return {
            root,
            parts: parts.map((p) => p.id),
            ready: parts.every((p) => DONE.includes(p.status)),
            waiting: [
                ...new Set(parts.filter((p) => !DONE.includes(p.status)).map((p) => p.station))
            ]
        };
    });
}

/** Every line that is part of an assembly, mapped to it. */
export function assemblyOf(lines: readonly AssemblyLine[]): Map<string, Assembly> {
    const out = new Map<string, Assembly>();
    for (const a of assemblies(lines)) for (const id of a.parts) out.set(id, a);
    return out;
}

/** The ready lines the pass may take out: one on its own, or a part of a dish whose parts are all ready. */
export function servable(lines: readonly AssemblyLine[]): string[] {
    const tied = assemblyOf(lines);
    return lines
        .filter((l) => l.status === "ready" && (tied.get(l.id)?.ready ?? true))
        .map((l) => l.id);
}

/**
 * With no pass, a station's bump is the end of the line - except for a part of
 * a dish, which waits (ready) for the others. These are the ready lines whose
 * dish is now whole, to be served together.
 */
export function assembledToServe(lines: readonly AssemblyLine[]): string[] {
    const status = new Map(lines.map((l) => [l.id, l.status]));
    return assemblies(lines)
        .filter((a) => a.ready)
        .flatMap((a) => a.parts.filter((id) => status.get(id) === "ready"));
}
