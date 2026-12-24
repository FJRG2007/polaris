/**
 * The call's event stream, kept open across an update.
 *
 * The browser reconnects a dropped stream by itself, but gives up for good on an
 * answer that is not a stream - the 502 an edge sends while an update rolls over.
 * A tab left with a dead stream never hears the roster move, a call ended, or its
 * seat taken, so it is opened again on a backoff.
 */

/**
 * How long to wait before opening the call's stream again, after the browser
 * gave up on it (it answered with something that was not a stream, as an edge
 * does while an update rolls over). Grows to a ceiling, so a dashboard that is
 * away for a minute and a half is asked about twenty times, not hundreds.
 */
export function streamRetryDelay(tries: number): number {
    return Math.min(1_000 * 2 ** Math.max(0, tries), 8_000);
}

/** Follow a call's stream until the returned function is called, or until it
 *  drops with the call no longer `live` - the server answers a seat that is gone
 *  with a refusal, which asking again never changes. */
export function followCallStream(options: {
    readonly meetingId: string;
    readonly onMessage: (event: MessageEvent<string>) => void;
    readonly live: () => boolean;
}): () => void {
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let tries = 0;
    let stopped = false;
    const listen = (): void => {
        const opened = new EventSource(
            `/api/chat/meetings/${encodeURIComponent(options.meetingId)}/stream`
        );
        source = opened;
        opened.onopen = () => {
            tries = 0;
        };
        opened.onmessage = options.onMessage;
        opened.onerror = () => {
            if (stopped || opened.readyState !== EventSource.CLOSED) return;
            opened.close();
            if (!options.live()) return;
            retry = setTimeout(() => {
                if (options.live()) listen();
            }, streamRetryDelay(tries++));
        };
    };
    listen();
    return () => {
        stopped = true;
        if (retry) clearTimeout(retry);
        source?.close();
    };
}
