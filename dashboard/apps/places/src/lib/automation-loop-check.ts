/**
 * The loop warning for the central editor: this automation's graph and the
 * Places automations beside it, read as rules, and the ring they would form said
 * in the viewer's words. Never a reason to refuse a save.
 *
 * Server-only (it speaks the viewer's language).
 */

import { ringWith, ruleOfGraph } from "./automation-loops";
import { placesTFor } from "./i18n";

export async function loopWarnings(input: {
    readonly actorId: string;
    readonly automationId: string;
    readonly name: string;
    readonly graph: unknown;
    readonly others: readonly {
        readonly id: string;
        readonly name: string;
        readonly graph: unknown;
    }[];
}): Promise<{ text: string }[]> {
    const mine = ruleOfGraph(input.automationId, input.name, input.graph);
    if (!mine) return [];
    const rest = input.others.flatMap((other) => {
        const rule = ruleOfGraph(other.id, other.name, other.graph);
        return rule ? [rule] : [];
    });
    const ring = ringWith(mine, rest);
    if (!ring) return [];
    const t = await placesTFor(input.actorId);
    const others = ring.names.filter((_, at) => ring.ids[at] !== input.automationId);
    const quoted = others.map((name) => `"${name}"`).join(", ");
    return [
        {
            text:
                others.length === 0
                    ? t("automations.loops.self")
                    : t("automations.loops.ring", { names: quoted })
        }
    ];
}
