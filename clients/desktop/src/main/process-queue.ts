/**
 * At most `limit` tasks running at once; the rest wait their turn in order.
 *
 * Starting a program is synchronous on the main process: Node's `execFile`
 * returns only once Windows has created the process, which a busy machine or
 * an antivirus scanning each new process can stretch to hundreds of
 * milliseconds. The launcher's listing starts every `reg query` and
 * PowerShell it needs in one `Promise.all`, so fifteen of those creations ran
 * back to back in one turn of the event loop and the window stopped answering
 * for seconds (`perf.log`: `main-stuck` beside `ProcessWrap:15`). Through a
 * queue each start is its own turn, and input and IPC are handled between
 * them. Free of Electron, for the tests.
 */
export function processQueue(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
    let running = 0;
    const waiting: (() => void)[] = [];
    const next = () => {
        running -= 1;
        waiting.shift()?.();
    };
    return <T>(task: () => Promise<T>): Promise<T> =>
        new Promise<T>((resolve, reject) => {
            const start = () => {
                running += 1;
                let started: Promise<T>;
                try {
                    started = task();
                } catch (error) {
                    started = Promise.reject(error);
                }
                started.then(resolve, reject).finally(next);
            };
            if (running < limit) start();
            else waiting.push(start);
        });
}
