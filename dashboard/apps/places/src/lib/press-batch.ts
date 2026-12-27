/**
 * Presses asked for in the same moment, sent as one call, each answered with its
 * own reply.
 *
 * Pure and client-safe.
 */

export function createBatch<Press, Answer>(
    send: (presses: Press[]) => Promise<readonly Answer[]>
): (press: Press) => Promise<Answer> {
    let queue: {
        press: Press;
        resolve: (answer: Answer) => void;
        reject: (reason: unknown) => void;
    }[] = [];
    const flush = async () => {
        const sent = queue;
        queue = [];
        try {
            const answers = await send(sent.map((entry) => entry.press));
            sent.forEach((entry, index) => {
                const answer = answers[index];
                if (answer === undefined) entry.reject(new Error("No answer"));
                else entry.resolve(answer);
            });
        } catch (caught) {
            for (const entry of sent) entry.reject(caught);
        }
    };
    return (press) =>
        new Promise<Answer>((resolve, reject) => {
            if (queue.length === 0) setTimeout(() => void flush(), 0);
            queue.push({ press, resolve, reject });
        });
}
