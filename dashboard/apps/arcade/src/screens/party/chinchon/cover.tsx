/** The cover of Chinchon: a run of one suit. */

import { cardOf } from "../../../lib/party/cards/spanish";
import { SpanishCover } from "../../kit/cards/spanish-cover";

const SHOWN = [5, 6, 7, 10, 11].map((rank) => cardOf(1, rank));

export function ChinchonCover() {
    return <SpanishCover cards={SHOWN} table="#4c0519" cloth="#881337" />;
}
