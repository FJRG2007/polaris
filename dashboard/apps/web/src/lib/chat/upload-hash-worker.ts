/**
 * Hashes one file off the page's thread (`upload-hash.ts`). The message carries
 * the blob; the answer is its SHA-256, or nothing when it could not be read.
 */

import { hashBlob } from "./upload-hash";

const scope = self as unknown as {
    onmessage: ((event: MessageEvent<{ blob: Blob }>) => void) | null;
    postMessage(message: unknown): void;
};

scope.onmessage = (event) => {
    hashBlob(event.data.blob).then(
        (hash) => scope.postMessage({ hash }),
        () => scope.postMessage({ failed: true })
    );
};
