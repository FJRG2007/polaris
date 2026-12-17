import { vi } from "vitest";

type Fn = ReturnType<typeof vi.fn>;
export type FakeDb = Record<string, Record<string, Fn>> & { $transaction: Fn; $executeRaw: Fn };

const EMPTY_RESULTS: Record<string, unknown> = {
    count: 0,
    findMany: [],
    deleteMany: { count: 0 },
    updateMany: { count: 0 }
};

/**
 * A stand-in for the Prisma client: any model, any method, answered with an
 * empty result until a test says otherwise (`db.project.findUnique.mockResolvedValue`).
 * Calls are recorded, so a test asserts which rows a move touched.
 */
export function fakeDb(): FakeDb {
    const models = new Map<string, Record<string, Fn>>();
    const root: Record<string, unknown> = {};
    const db = new Proxy(root, {
        get(_target, key) {
            if (typeof key !== "string") return undefined;
            if (key === "$transaction") {
                return (root.$transaction ??= vi.fn(async (run: (tx: unknown) => unknown) =>
                    run(db)
                ));
            }
            if (key === "$executeRaw") return (root.$executeRaw ??= vi.fn(async () => 0));
            let model = models.get(key);
            if (!model) {
                const methods = new Map<string, Fn>();
                model = new Proxy({} as Record<string, Fn>, {
                    get(_inner, method) {
                        if (typeof method !== "string") return undefined;
                        let fn = methods.get(method);
                        if (!fn) {
                            fn = vi.fn(async () => EMPTY_RESULTS[method]);
                            methods.set(method, fn);
                        }
                        return fn;
                    }
                });
                models.set(key, model);
            }
            return model;
        }
    });
    return db as unknown as FakeDb;
}

export const actor = (id: string, isAdmin = false) => ({ id, isAdmin });
