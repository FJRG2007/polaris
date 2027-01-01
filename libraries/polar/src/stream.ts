import type { Answer, StreamPart } from "./types.js";

/**
 * An answer as it is written: iterate it once for the parts, and `final()` for
 * the whole. Leaving the loop early cancels the request.
 */
export class PolarStream<A extends Answer<unknown> = Answer> implements AsyncIterable<StreamPart> {
    readonly #steps: AsyncGenerator<StreamPart, A>;
    readonly #abort: AbortController;
    readonly #final: Promise<A>;
    #resolve!: (answer: A) => void;
    #reject!: (reason: unknown) => void;
    #taken = false;

    constructor(steps: AsyncGenerator<StreamPart, A>, abort: AbortController) {
        this.#steps = steps;
        this.#abort = abort;
        this.#final = new Promise<A>((resolve, reject) => {
            this.#resolve = resolve;
            this.#reject = reject;
        });
        // A failure is thrown by the loop; `final()` is optional.
        this.#final.catch(() => {});
    }

    [Symbol.asyncIterator](): AsyncIterator<StreamPart> {
        if (this.#taken) throw new Error("This stream is already being read.");
        this.#taken = true;
        return this.#read();
    }

    async *#read(): AsyncGenerator<StreamPart> {
        let settled = false;
        try {
            let next = await this.#steps.next();
            while (!next.done) {
                if (next.value.type === "finish") {
                    settled = true;
                    this.#resolve(next.value.answer as A);
                }
                yield next.value;
                next = await this.#steps.next();
            }
        } catch (error) {
            settled = true;
            this.#reject(error);
            throw error;
        } finally {
            if (!settled) {
                const reason = new DOMException("The stream was stopped before it finished.", "AbortError");
                this.#abort.abort(reason);
                this.#reject(reason);
                void this.#steps.return(undefined as never).catch(() => {});
            }
        }
    }

    /** The whole answer, reading the stream first if nobody is. */
    async final(): Promise<A> {
        if (!this.#taken) {
            for await (const _part of this) {
                // Only the end is wanted.
            }
        }
        return this.#final;
    }

    /** Stop the request. */
    abort(): void {
        this.#abort.abort();
    }
}
