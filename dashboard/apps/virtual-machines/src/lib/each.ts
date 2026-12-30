/** Hypervisors read at once, and machines read at once on each. */
const WIDTH = 6;

/** A few at a time, each on its own: one that fails or does not answer holds up nobody else. */
export async function each<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
    const queue = [...items];
    await Promise.all(
        Array.from({ length: Math.min(WIDTH, queue.length) }, async () => {
            for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
                await work(item).catch((caught: unknown) =>
                    console.error("polaris: a machine could not be looked at:", caught instanceof Error ? caught.name : "error")
                );
            }
        })
    );
}
