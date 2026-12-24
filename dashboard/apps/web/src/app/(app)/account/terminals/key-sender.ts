/**
 * Keystrokes on their way to a pane (`input.keys`): one frame in flight at a
 * time, so they arrive in the order typed, with what is typed meanwhile joined
 * into the next one. After a failure the queue is dropped rather than replayed:
 * keys sent late could run a command nobody is looking at any more.
 */

/** The most bytes one frame carries, as the terminal takes it. */
export const KEYS_FRAME_BYTES = 4096;
/** The most that may wait; a larger paste is refused whole. */
export const KEYS_QUEUE_BYTES = 64 * 1024;
/** Between frames, to stay well under the relay's frames per second. */
const GAP_MS = 30;

/**
 * What the screen's emulator answers by itself when the output asks it
 * something (cursor position, device attributes, colors, focus). The real
 * terminal already answered, so these are not keys.
 */
const REPLY =
    // eslint-disable-next-line no-control-regex
    /^\x1b(\[[?>=]?[\d;]*c|\[(?!1;[2-8]R)\??\d+;\d+R|\[\??0n|\[\?[\d;]+\$y|\[[IO]|P[\s\S]*\x1b\\|\]\d+;[^\x07\x1b]*(\x07|\x1b\\))$/;

export interface KeySender {
    push: (typed: string) => void;
    stop: () => void;
}

/**
 * @param send one frame of base64; answers `inserted` or why it was not.
 * @param failed called with that reason, or `tooLarge` for a refused paste.
 */
export function createKeySender(send: (data: string) => Promise<string>, failed: (outcome: string) => void): KeySender {
    let queue: number[] = [];
    let busy = false;
    let stopped = false;

    const pump = async (): Promise<void> => {
        if (busy || stopped || queue.length === 0) return;
        busy = true;
        const frame = queue.splice(0, KEYS_FRAME_BYTES);
        const outcome = await send(btoa(String.fromCharCode(...frame))).catch(() => "failed");
        if (outcome !== "inserted") {
            queue = [];
            if (!stopped) failed(outcome);
        }
        await new Promise((resolve) => setTimeout(resolve, GAP_MS));
        busy = false;
        void pump();
    };

    return {
        push(typed) {
            if (stopped || REPLY.test(typed)) return;
            const bytes = new TextEncoder().encode(typed);
            if (queue.length + bytes.length > KEYS_QUEUE_BYTES) return failed("tooLarge");
            for (const byte of bytes) queue.push(byte);
            void pump();
        },
        stop() {
            stopped = true;
            queue = [];
        }
    };
}
