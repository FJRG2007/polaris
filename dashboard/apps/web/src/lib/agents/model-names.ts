/**
 * Model names a picker can tell apart: two models one list names the same
 * ("Qwen4 35B" for several ids) carry their id after the name. Shared by the
 * endpoint lists that are stored and the picker that shows them, so both name
 * a repeat the same way. Pure, so it runs on the client.
 */

/** Longest name kept, as the model catalog stores it. */
export const MAX_MODEL_NAME = 200;

/** Every entry with its name told apart from the others' in the same list. Pure. */
export function distinctNames<M extends { model: string; name: string }>(
    models: readonly M[]
): M[] {
    const counts = new Map<string, number>();
    for (const entry of models) {
        const key = entry.name.toLowerCase();
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return models.map((entry) =>
        (counts.get(entry.name.toLowerCase()) ?? 0) > 1 && entry.name !== entry.model
            ? { ...entry, name: `${entry.name} - ${entry.model}`.slice(0, MAX_MODEL_NAME) }
            : entry
    );
}
