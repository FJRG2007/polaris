/** A presentation as the TV and the presenter view are handed it. Safe for both sides. */

import type * as deck from "@/lib/office/deck";
import type { RenderSlide } from "@polaris/pptx-render";

interface Noted {
    /** Each slide's speaker notes. Absent in what the TV is sent. */
    readonly notes?: readonly string[];
}

export interface PptxShowDeck extends Noted {
    readonly type: "pptx";
    readonly slides: readonly RenderSlide[];
}

export interface OfficeShowDeck extends Noted {
    readonly type: "office";
    readonly slides: readonly deck.Slide[];
    readonly boxes: readonly (readonly [string, readonly deck.Box[]])[];
    readonly transitions: readonly (readonly [string, unknown])[];
    readonly animations: readonly (readonly [string, unknown])[];
    readonly theme: readonly (readonly [string, string])[];
    readonly backgrounds: readonly (readonly [string, string])[];
}

export type ShowDeck = PptxShowDeck | OfficeShowDeck;
