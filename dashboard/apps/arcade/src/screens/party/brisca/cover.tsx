/** The cover of Brisca: the four aces and threes that decide it. */

import { cardOf } from "../../../lib/party/cards/spanish";
import { SpanishCover } from "../../kit/cards/spanish-cover";

const SHOWN = [cardOf(2, 3), cardOf(0, 1), cardOf(1, 1), cardOf(3, 12)];

export function BriscaCover() {
    return <SpanishCover cards={SHOWN} table="#14532d" cloth="#166534" />;
}
