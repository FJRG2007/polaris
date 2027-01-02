/**
 * What the Runners screens ask GitHub for while they render, answered from the
 * last answer and asked again behind it: only something never read waits.
 * Display only - an action reads GitHub itself.
 */

import type { SetupStep } from "./setup";
import type { CiChoice } from "@polaris/core";
import type { Read, RunPage } from "./actions-api";
import { staleWhileRevalidate } from "@polaris/core/stale-while-revalidate";

/** Past GitHub's own ten-second limit, so a first read is not given up on. */
const WAIT_MS = 15_000;

export interface CiFacts {
    choice: CiChoice | null;
    denied: boolean;
    adopted: string[] | null;
    outdated: boolean;
}

export const lastRunReads = staleWhileRevalidate<Read<RunPage>>({ freshMs: 60_000, waitMs: WAIT_MS, maxKeys: 500 });
export const ciReads = staleWhileRevalidate<CiFacts>({ freshMs: 60_000, waitMs: WAIT_MS, maxKeys: 200 });
export const setupReads = staleWhileRevalidate<SetupStep[] | null>({ freshMs: 15_000, waitMs: WAIT_MS, maxKeys: 50 });
