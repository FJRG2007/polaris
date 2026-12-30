/**
 * Mail an app sends to somebody who has no account, over the channel account
 * mail uses. The app owns consent, rate limits and unsubscribing.
 *
 * Server-only.
 */

import type { EmailMessage } from "@/lib/mail/types";
import { getAuthMailStatus, sendAuthEmail } from "@/lib/auth-mail";

/** Whether this deployment can send mail at all right now. */
export async function available(): Promise<boolean> {
    return (await getAuthMailStatus()).ready;
}

export async function send(message: EmailMessage): Promise<{ error?: string }> {
    return sendAuthEmail(message, null);
}
