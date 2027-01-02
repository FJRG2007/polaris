/** The parts of an extension context the stores use, in memory. */
export function fakeContext() {
    const state = new Map<string, unknown>();
    const secrets = new Map<string, string>();
    const memento = {
        get: <T>(key: string, fallback?: T) => (state.has(key) ? (state.get(key) as T) : fallback) as T,
        update: async (key: string, value: unknown) => void state.set(key, value),
        keys: () => [...state.keys()]
    };
    return {
        state,
        secrets,
        context: {
            globalState: memento,
            workspaceState: memento,
            secrets: {
                get: async (key: string) => secrets.get(key),
                store: async (key: string, value: string) => void secrets.set(key, value),
                delete: async (key: string) => void secrets.delete(key)
            }
        } as never
    };
}
