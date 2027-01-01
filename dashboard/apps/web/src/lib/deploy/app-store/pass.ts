/** Gives back the room of what deployed apps no longer keep. */

import { sweepExpired } from "./entries";
import { sweepReleased } from "./files";

export async function runAppStorePass(): Promise<{ expired: number; files: number }> {
    return { expired: await sweepExpired(), files: await sweepReleased() };
}
