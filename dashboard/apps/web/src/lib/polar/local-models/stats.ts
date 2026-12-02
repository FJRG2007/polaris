/**
 * Speed of a local model's answers - time to first token and tokens per
 * second, LM Studio's stats line - measured from the answer's own stream as it
 * passes through, whatever asked for it (Chat, Code, the gateway).
 *
 * Pure: `meterStream` only wraps a stream it is handed.
 */

export interface AnswerSample {
    readonly at: number;
    /** From the request to the first token, ms. */
    readonly ttftMs: number | null;
    readonly outputTokens: number | null;
    readonly tokensPerSecond: number | null;
}

/** Samples kept per model. */
export const SAMPLES_KEPT = 20;

/** What the usage line of an OpenAI-compatible stream says was written, or null. Pure. */
export function usageTokens(line: string): number | null {
    if (!line.startsWith("data:")) return null;
    const data = line.slice(5).trim();
    if (!data.includes('"usage"')) return null;
    try {
        const parsed = JSON.parse(data) as { usage?: { completion_tokens?: unknown } | null };
        const tokens = parsed.usage?.completion_tokens;
        return typeof tokens === "number" && tokens >= 0 ? tokens : null;
    } catch {
        return null;
    }
}

/** Whether a stream line carries a token of the answer (text, reasoning or a tool call). Pure. */
export function carriesToken(line: string): boolean {
    if (!line.startsWith("data:")) return false;
    return /"(content|reasoning_content|reasoning|arguments)":"[^"]/.test(line);
}

/** One answer's sample from its timings. Pure. */
export function sampleOf(input: { startedAt: number; firstTokenAt: number | null; endedAt: number; outputTokens: number | null }): AnswerSample {
    const ttftMs = input.firstTokenAt === null ? null : Math.max(0, input.firstTokenAt - input.startedAt);
    const writing = input.firstTokenAt === null ? 0 : input.endedAt - input.firstTokenAt;
    // The first token is counted in the time to it; the rest over the writing time.
    const tokensPerSecond =
        input.outputTokens !== null && input.outputTokens > 1 && writing > 0 ? Math.round(((input.outputTokens - 1) / (writing / 1000)) * 10) / 10 : null;
    return { at: input.endedAt, ttftMs, outputTokens: input.outputTokens, tokensPerSecond };
}

/** The median of what is known, or null. Pure. */
export function median(values: readonly (number | null)[]): number | null {
    const known = values.filter((value): value is number => value !== null).sort((a, b) => a - b);
    if (known.length === 0) return null;
    const middle = Math.floor(known.length / 2);
    return known.length % 2 ? known[middle]! : Math.round(((known[middle - 1]! + known[middle]!) / 2) * 10) / 10;
}

/** A model's samples as the screen reads them. Pure. */
export function summarize(samples: readonly AnswerSample[]): { ttftMs: number | null; tokensPerSecond: number | null; answers: number; lastAt: number | null } {
    return {
        ttftMs: median(samples.map((sample) => sample.ttftMs)),
        tokensPerSecond: median(samples.map((sample) => sample.tokensPerSecond)),
        answers: samples.length,
        lastAt: samples.length ? Math.max(...samples.map((sample) => sample.at)) : null
    };
}

/**
 * The same stream, read as it passes: the first token's time and the usage
 * line's count, handed to `done` once when it ends, is canceled or breaks.
 * A body that is not an event stream is passed untouched and timed whole.
 */
export function meterStream(
    body: ReadableStream<Uint8Array>,
    startedAt: number,
    done: (sample: AnswerSample) => void,
    now: () => number = Date.now
): ReadableStream<Uint8Array> {
    const decoder = new TextDecoder();
    let buffered = "";
    let firstTokenAt: number | null = null;
    let outputTokens: number | null = null;
    let reported = false;
    const report = () => {
        if (reported) return;
        reported = true;
        try {
            done(sampleOf({ startedAt, firstTokenAt, endedAt: now(), outputTokens }));
        } catch {
            // A stat is never worth an answer.
        }
    };
    const read = (text: string) => {
        buffered += text;
        let newline = buffered.indexOf("\n");
        while (newline >= 0) {
            const line = buffered.slice(0, newline).trim();
            buffered = buffered.slice(newline + 1);
            if (firstTokenAt === null && carriesToken(line)) firstTokenAt = now();
            const tokens = usageTokens(line);
            if (tokens !== null) outputTokens = tokens;
            newline = buffered.indexOf("\n");
        }
        // A line can be long (a whole tool call); never hold more than one.
        if (buffered.length > 1_000_000) buffered = buffered.slice(-1000);
    };
    const reader = body.getReader();
    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const next = await reader.read();
                if (next.done) {
                    read(decoder.decode());
                    if (buffered.trim()) read("\n");
                    report();
                    controller.close();
                    return;
                }
                read(decoder.decode(next.value, { stream: true }));
                controller.enqueue(next.value);
            } catch (error) {
                report();
                controller.error(error);
            }
        },
        async cancel(reason) {
            report();
            await reader.cancel(reason).catch(() => undefined);
        }
    });
}
