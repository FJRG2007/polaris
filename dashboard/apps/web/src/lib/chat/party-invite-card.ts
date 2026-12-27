/**
 * The invite to a party game (quiz, board games, sea battle): an ordinary
 * message from the host whose body is a Markdown link, so it is unread, alerts
 * and previews as any message does, sealed or not. The conversation draws the
 * card from the target and reads the match each time, which is how the card
 * says the match has ended.
 *
 * Pure, so both sides and the tests read one rule.
 */

import { z } from "zod";
import { escapeLabel } from "./game-server-card";

export const partyCodeSchema = z.string().regex(/^[0-9A-Z]{4,12}$/);

const INVITE_BODY = /^\[(?:[^\\\]]|\\.)+\]\(polaris-party-invite:([^()\s]+)\)$/;

/**
 * @param label - In the reader's language; what screens showing text read.
 * @throws When the code is not a join code.
 */
export function partyInviteMark(code: string, label: string): string {
    const parsed = partyCodeSchema.parse(code);
    return `[${escapeLabel(label) || parsed}](polaris-party-invite:${parsed})`;
}

/** The join code a message body invites to, or null for any other body. */
export function partyInviteIn(body: string): string | null {
    const parsed = partyCodeSchema.safeParse(INVITE_BODY.exec(body.trim())?.[1]);
    return parsed.success ? parsed.data : null;
}

export type PartyInviteCardView =
    | { readonly state: "ended" }
    | {
          readonly state: "open";
          readonly code: string;
          /** The address that joins it, as its app serves it. */
          readonly path: string;
          readonly game: string;
          readonly host: string;
      };
