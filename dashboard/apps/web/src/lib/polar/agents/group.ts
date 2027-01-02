/**
 * A chat with more than one agent: who answers a message, and what the one
 * answering is told about the others. Pure.
 */

/** Agents beside the one that leads. */
export const GROUP_MEMBERS_MAX = 4;

export interface GroupAgent {
    id: string;
    name: string;
}

/** Where `body` names `name` with an @, as a whole word: [start, end], or null. */
function mentionAt(body: string, name: string): [number, number] | null {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const found = new RegExp(`(^|[^\\w@])@${escaped}(?![\\w-])`, "iu").exec(body);
    return found ? [found.index + found[1]!.length, found.index + found[0].length] : null;
}

export const mentionsName = (body: string, name: string): boolean => mentionAt(body, name) !== null;

/** The member named first in the message; without a name, the lead. */
export function pickSpeaker<T extends GroupAgent>(lead: T, members: readonly T[], text: string): T {
    let best: { agent: T; at: number } | null = null;
    let rest = text;
    // Longest name first, so "Sales EU" is not taken for "Sales".
    for (const agent of [lead, ...members].sort((a, b) => b.name.length - a.name.length)) {
        const span = mentionAt(rest, agent.name);
        if (!span) continue;
        const [start, end] = span;
        if (!best || start < best.at) best = { agent, at: start };
        // Blanked in place, so a shorter name inside it is not read again.
        rest = rest.slice(0, start) + " ".repeat(end - start) + rest.slice(end);
    }
    return best?.agent ?? lead;
}

export function groupBrief(speaker: GroupAgent, others: readonly GroupAgent[]): string {
    return [
        `This chat has more than one agent, and you are answering as "${speaker.name}".`,
        `The others: ${others.map((agent) => `"${agent.name}"`).join(", ")}. Earlier answers may be theirs.`,
        "If one of them should do part of this, ask it by name with the subagent tool; ask at most three times, then answer yourself. The person reaches one directly by writing @ and its name."
    ].join(" ");
}
