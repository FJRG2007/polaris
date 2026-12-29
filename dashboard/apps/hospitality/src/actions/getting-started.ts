"use server";

/** The home's "Getting started" list (lib/getting-started): a manager's only (`hospitality.manage`). */

import { venueOnly } from "../model/order-schemas";
import { readSetupFacts } from "../lib/getting-started";
import type { SetupFacts } from "../model/getting-started";
import { scoped } from "../lib/reach";
import { invalid, outcome, type Outcome } from "../lib/outcome";

export async function readGettingStartedAction(raw: unknown): Promise<Outcome<{ facts: SetupFacts }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.read", scoped(input.data, async () => ({ facts: await readSetupFacts(input.data.venueId) })));
}
