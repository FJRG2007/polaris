/**
 * At most `max` tasks running at once, the rest started in the order they
 * were asked for. A task that fails frees its place like one that finishes.
 */
export function limitConcurrency(max: number) {
    let running = 0;
    const waiting: (() => void)[] = [];
    const next = () => {
        running--;
        waiting.shift()?.();
    };
    return function run<T>(task: () => Promise<T>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            const start = () => {
                running++;
                task().then(resolve, reject).finally(next);
            };
            if (running < max) start();
            else waiting.push(start);
        });
    };
}
