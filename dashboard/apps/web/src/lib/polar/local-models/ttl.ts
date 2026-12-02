/**
 * Which loaded models to let go, and when: LM Studio's idle TTL ("auto-evict
 * after N minutes unused") on top of Ollama's own keep-alive.
 *
 * Ollama unloads a model when its keep-alive runs out, and every request sets
 * that keep-alive afresh - to the server's default (`OLLAMA_KEEP_ALIVE`) when
 * the request names none, which an OpenAI-compatible request never does. So a
 * model whose own idle time differs from the server's has it put back after
 * each answer, and anything loaded past its time (by a load of its own, by a
 * gateway caller) is unloaded when the plan next runs: after every answer and
 * every read of the models screen. No timer runs for it.
 *
 * Pure.
 */

export interface LoadedModel {
    readonly tag: string;
    /** When Ollama will unload it on its own (ms), or null for never. */
    readonly expiresAt: number | null;
}

export interface IdleSetting {
    /** Minutes unused before it is unloaded; 0 is the server's default. */
    readonly idleMinutes: number;
}

export type KeepAliveAction =
    | { readonly tag: string; readonly action: "unload" }
    | { readonly tag: string; readonly action: "keep"; readonly seconds: number };

/** How far Ollama's own expiry may run past ours before it is corrected. */
const SLACK_MS = 30_000;

/**
 * What to do to each loaded model now. `lastUsed` is when Polaris last saw
 * each answer; a model with no answer seen since this process started counts
 * from when it would have been loaded with the server's default, i.e. it is
 * given its full idle time from now. Pure.
 */
export function keepAlivePlan(
    loaded: readonly LoadedModel[],
    settings: ReadonlyMap<string, IdleSetting>,
    lastUsed: ReadonlyMap<string, number>,
    now: number
): KeepAliveAction[] {
    const actions: KeepAliveAction[] = [];
    for (const model of loaded) {
        const idle = settings.get(model.tag)?.idleMinutes ?? 0;
        if (idle <= 0) continue;
        const ttl = idle * 60_000;
        const used = lastUsed.get(model.tag);
        if (used === undefined) {
            // Never seen answering: give it its time from now, unless Ollama
            // already lets it go sooner.
            if (model.expiresAt === null || model.expiresAt - now > ttl + SLACK_MS) {
                actions.push({ tag: model.tag, action: "keep", seconds: Math.ceil(ttl / 1000) });
            }
            continue;
        }
        const left = used + ttl - now;
        if (left <= 0) {
            actions.push({ tag: model.tag, action: "unload" });
            continue;
        }
        if (model.expiresAt === null || Math.abs(model.expiresAt - (used + ttl)) > SLACK_MS) {
            actions.push({ tag: model.tag, action: "keep", seconds: Math.ceil(left / 1000) });
        }
    }
    return actions;
}

/** Ollama's `expires_at` as milliseconds, or null for a model kept forever (a year out or more). Pure. */
export function readExpiry(value: unknown, now: number): number | null {
    if (typeof value !== "string") return null;
    const at = Date.parse(value);
    if (Number.isNaN(at)) return null;
    return at - now > 365 * 24 * 3600_000 ? null : at;
}
