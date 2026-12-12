/**
 * A zip archive inflated on fflate's worker threads, not the main process.
 * Plugin packages (up to 400 MB unpacked) and toolchain archives were inflated
 * with `unzipSync`, which held the window for seconds on every plugin update
 * or tool install (docs/bugs/BUG-0382).
 */

import { unzip, type Unzipped } from "fflate";

export function unzipOffThread(bytes: Uint8Array): Promise<Unzipped> {
    return new Promise((resolve, reject) => {
        unzip(bytes, (error, files) => (error ? reject(error) : resolve(files)));
    });
}
