/**
 * A shared "Your Polaris" recap: an ordinary message from whoever shared it,
 * with the recap picture attached, whose body is a Markdown link to the year.
 * Screens that show a message as text (previews, toasts, quotes, older clients)
 * read the link's words; the conversation draws the card from the target. It is
 * all in the body, so a sealed conversation draws it once the body is opened,
 * and the server never needs to read it.
 */

import * as core from "@polaris/core";
import { escapeLabel } from "./game-server-card";

const SCHEME = "polaris-year-recap:";

/** The whole body: escaped words in brackets, then the year. */
const BODY = /^\[(?:[^\\\]]|\\.)+\]\(polaris-year-recap:(\d{4})\)$/;

/**
 * The body of the message that carries a recap picture.
 *
 * @param label - What a screen that shows the message as text reads, in the
 *   recipient's language.
 */
export function yearRecapMark(year: number, label: string): string {
    return `[${escapeLabel(label) || `Polaris ${year}`}](${SCHEME}${year})`;
}

/** The year a message body shares the recap of, or null for any other body. */
export function yearRecapIn(body: string): number | null {
    const year = Number(BODY.exec(body.trim())?.[1]);
    return year >= core.FIRST_RECAP_YEAR ? year : null;
}
