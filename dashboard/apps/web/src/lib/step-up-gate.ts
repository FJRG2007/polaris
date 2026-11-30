/**
 * The server half of "confirm it is you first" for an action whose screen asks
 * once and retries.
 *
 * A refusal here carries `stepUp: true`, which tells the screen the cure is a
 * proof rather than a retry: it opens the step-up dialog and runs the same action
 * again once the proof stands (`useStepUpGate`). The proof itself is the
 * session's own grant from `step-up-grant`, so it is scoped to this session and
 * this purpose and lapses by the clock.
 */

import { getTranslations } from "@/lib/i18n/request";
import { stepUpGranted, type StepUpPurpose } from "@/lib/step-up-grant";

export interface StepUpRefusal {
    error: string;
    stepUp: true;
}

/** Null when this session proved itself for `purpose` a moment ago; otherwise the
 *  refusal the action returns as is. */
export async function stepUpRefusal(
    user: { id: string; sessionId: string },
    purpose: StepUpPurpose
): Promise<StepUpRefusal | null> {
    if (await stepUpGranted(user.id, user.sessionId, purpose)) return null;
    return { error: (await getTranslations("accountSecurity"))("errors.confirmFirst"), stepUp: true };
}
