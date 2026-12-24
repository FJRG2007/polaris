/**
 * How somebody has decided their profile should look.
 *
 * Five decisions, and none of them is a picture: a background for the band when
 * there is no banner over it, something worn around the face, a plate behind the
 * name, colors across the name itself, and a treatment on the card. They are
 * catalog choices rather than uploads on purpose. A decoration somebody
 * uploads is an image served next to every face in the product - which is a
 * moderation queue, a storage bill and a way to put anything at all beside your
 * name in a list of colleagues. A catalog is none of those, and it is the
 * reason this can simply be on for everybody instead of being sold.
 *
 * Everything in the catalogs is drawn from parameters - colors, an angle, a
 * width - rather than named art. So there is no asset to fetch, nothing to go
 * missing behind a proxy, and a new entry is a line in a list here rather than a
 * file, a license and a size budget. It also means the renderer is one small
 * piece of code for all of them instead of a switch that grows by one arm per
 * entry.
 *
 * All of it is data and pure functions: the parsing of what was stored, the
 * checking of a color, the CSS a choice turns into. What the browser does with
 * that is a component's business.
 */

/**
 * The most people one request may ask about at once.
 *
 * More than any one screen draws, and the ceiling the endpoint refuses beyond -
 * so it is here rather than in the route, where only one of the two halves could
 * read it. The browser asks about every face it has drawn since the page loaded,
 * which passes a screenful over a long session, and a browser that asked for
 * more than this was answered with a refusal it has nowhere to show: names and
 * decorations simply stopped moving for the rest of the session. It has to know
 * where to cut, and it can only know if the number is written once.
 */
export const MAX_PEOPLE_PER_STYLE_ASK = 200;

/** A flat color behind a profile, or two of them and an angle. */
export type BannerFill =
    | { readonly kind: "solid"; readonly color: string }
    | {
          readonly kind: "gradient";
          readonly angle: number;
          readonly from: string;
          readonly to: string;
      };

/** The whole of somebody's appearance, after checking. Every field is null for
 *  an account that has never opened the panel, which is almost all of them. */
export interface ProfileStyle {
    readonly banner: BannerFill | null;
    readonly decoration: string | null;
    readonly nameplate: string | null;
    readonly effect: string | null;
    readonly nameStyle: string | null;
}

export const NO_PROFILE_STYLE: ProfileStyle = {
    banner: null,
    decoration: null,
    nameplate: null,
    effect: null,
    nameStyle: null
};

/** Six hex digits with a hash. Three-digit shorthand, names and `rgb()` are all
 *  refused rather than converted: one stored spelling is what keeps a color
 *  comparable, and every picker in the panel emits this one. */
const HEX = /^#[0-9a-f]{6}$/;

/** A color as it will be stored, or null for anything that is not one. */
export function readHex(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const hex = value.trim().toLowerCase();
    return HEX.test(hex) ? hex : null;
}

/** An angle in degrees, wrapped into a turn. A gradient at 400 degrees is a
 *  gradient at 40, and refusing it would be refusing arithmetic. */
export function readAngle(value: unknown): number {
    const angle = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(angle)) return 135;
    return ((Math.round(angle) % 360) + 360) % 360;
}

/**
 * What was stored, as a fill.
 *
 * The stored form is a short tagged string - `solid:#1b6ac9`, or
 * `gradient:135:#1b6ac9:#8b3ad6` - rather than four columns. It is one value
 * that is only ever read and written whole, and the day a third kind of
 * background exists it is an arm here rather than a migration on a table every
 * account has a row in.
 *
 * Anything that does not parse is no fill at all: a profile falls back to the
 * color taken from its own face, which is a good answer and never a wrong one.
 */
export function readFill(value: unknown): BannerFill | null {
    if (typeof value !== "string") return null;
    const parts = value.trim().split(":");
    if (parts[0] === "solid") {
        const color = readHex(parts[1]);
        return color ? { kind: "solid", color } : null;
    }
    if (parts[0] === "gradient") {
        const from = readHex(parts[2]);
        const to = readHex(parts[3]);
        if (!from || !to) return null;
        return { kind: "gradient", angle: readAngle(parts[1]), from, to };
    }
    return null;
}

export function writeFill(fill: BannerFill | null): string | null {
    if (!fill) return null;
    if (fill.kind === "solid") return `solid:${fill.color}`;
    return `gradient:${fill.angle}:${fill.from}:${fill.to}`;
}

/** The fill as CSS. A solid color is still written as a gradient of itself so
 *  that whatever draws it has one property to set, and swapping between the two
 *  does not swap between `background-color` and `background-image`. */
export function fillCss(fill: BannerFill): string {
    if (fill.kind === "solid") return `linear-gradient(${fill.color}, ${fill.color})`;
    return `linear-gradient(${fill.angle}deg, ${fill.from} 0%, ${fill.to} 100%)`;
}

/**
 * One painted layer of a decoration.
 *
 * A decoration is a small stack of these rather than a single band of color,
 * which is the whole difference between a ring and something worth choosing: a
 * quiet track with one bright bead running round it, a dashed edge turning under
 * a still one, four points of light that come and go. Three families cover all
 * of it - a circle, a piece of a circle, and a handful of glyphs spaced around
 * one - so the renderer stays one small piece of code instead of a switch that
 * grows an arm per entry, and a new decoration is a line in a list here.
 *
 * Every distance is a fraction of the face's width, never a length: the same
 * decoration is drawn at 20 pixels beside a message and at 72 on a card, and a
 * geometry in pixels would be a different ornament at each of them. `at` is the
 * radius the layer is drawn on, measured from the middle of the face, so 0.5 is
 * its outer edge.
 *
 * `spin`, `twinkle` and `pulse` are the seconds one whole cycle takes, and every
 * cycle ends exactly where it began - a turn is a full turn, a twinkle comes
 * back to the opacity it started at. An animation that visibly finishes and
 * starts again reads as a fault rather than as an ornament, which is the one
 * thing an ornament may not do. `spin` is signed, and negative turns the other
 * way: two rings turning opposite ways is what makes them read as two rings.
 *
 * Everything that moves is behind `prefers-reduced-motion` where it is drawn - a
 * decoration is exactly the kind of ornament somebody turns animation off to be
 * rid of.
 */
/**
 * One mark in a drawn decoration.
 *
 * Shapes rather than only path data, because most of what a drawing is made of
 * is circles and ellipses and writing those as arcs is how a cat ends up with
 * one ear. Coordinates are in the same 100-unit box everything else is drawn in,
 * so a mark is placed once and is the same ornament at 20 pixels in a list and
 * at 96 on a card.
 */
export type ArtMark = {
    readonly fill?: string;
    readonly stroke?: string;
    readonly width?: number;
    readonly opacity?: number;
} & (
    | { readonly shape: "path"; readonly d: string }
    | { readonly shape: "circle"; readonly cx: number; readonly cy: number; readonly r: number }
    | {
          readonly shape: "ellipse";
          readonly cx: number;
          readonly cy: number;
          readonly rx: number;
          readonly ry: number;
          /** Degrees, clockwise, about its own center. */
          readonly rotate?: number;
      }
);

export type DecorationLayer =
    | {
          readonly kind: "ring";
          readonly at: number;
          readonly thickness: number;
          /** One color for a flat ring, two for a gradient across it. */
          readonly colors: readonly string[];
          readonly opacity?: number;
          /** How long a painted piece is and how long the gap after it, in the
           *  same fractions of the face. A dashed ring reads as machined where a
           *  solid one reads as a border. */
          readonly dash?: readonly [number, number];
          readonly spin?: number;
          readonly pulse?: number;
      }
    | {
          readonly kind: "arc";
          readonly at: number;
          readonly thickness: number;
          readonly colors: readonly string[];
          /** How much of the circle it covers, in degrees, and where it starts -
           *  zero being the top. */
          readonly sweep: number;
          readonly start?: number;
          readonly opacity?: number;
          readonly spin?: number;
      }
    | {
          readonly kind: "art";
          /**
           * The corner and size of what is drawn, as fractions of the face.
           *
           * Declared rather than measured: path data cannot be asked how big it
           * is without a browser, and the one thing every decoration has to
           * promise - that it never grows the layout - has to be checkable in a
           * test. So the author states the box and `layerReach` believes them,
           * and a drawing that wandered outside it is a drawing that was clipped
           * rather than one that pushed a row apart.
           */
          readonly bounds: readonly [number, number, number, number];
          readonly marks: readonly ArtMark[];
          /**
           * Drawn over the face rather than behind it.
           *
           * The one exception to "a decoration paints in the band". A cat asleep
           * on somebody's head is on their head: it rests on the rim and a paw
           * hangs over it, and drawn behind the photograph it is a pair of ears
           * with no cat. Covering a corner of your own picture is the whole
           * point of wearing one, which is not true of a ring.
           */
          readonly front?: boolean;
          readonly opacity?: number;
          /**
           * Seconds, and only while somebody is pointing at the face.
           *
           * A drawing that moves on its own is a drawing that moves in thirty
           * places at once on a busy screen, which is a fidgeting list rather
           * than an ornament. Waking when it is looked at is the whole charm and
           * costs nothing when nobody is.
           */
          readonly wake?: number;
          readonly motion?: "sway" | "bob";
      }
    | {
          readonly kind: "orbit";
          readonly shape: "dot" | "star" | "petal";
          readonly at: number;
          /** How wide one glyph is, as a fraction of the face. */
          readonly size: number;
          readonly count: number;
          /** Taken in turn, so two colors alternate around the circle. */
          readonly colors: readonly string[];
          readonly opacity?: number;
          readonly spin?: number;
          readonly twinkle?: number;
      };

/**
 * Something worn around a face.
 *
 * `width` is the band the decoration is given on every side, and it is the only
 * field the rest of the product reads: the picture is drawn inward by that much
 * so a decoration never grows the face, never changes a layout, and is never cut
 * in half by a scrolling panel. What somebody gives up for one is a couple of
 * pixels of their own photograph.
 */
export interface AvatarDecoration {
    readonly id: string;
    readonly label: string;
    /** How much of the face's width the decoration takes on each side, as a
     *  fraction. Small: this sits around faces drawn at 20 pixels in a list as
     *  well as at 72 on a card. */
    readonly width: number;
    readonly layers: readonly DecorationLayer[];
    readonly glow?: string;
    /** Worn only by somebody who unlocked it in a year in review; every other one is free. */
    readonly earned?: boolean;
}

/** One type's decoration from the year in review: rings and points in its own colors. */
function recapDecoration(
    archetype: string,
    label: string,
    from: string,
    to: string,
    shape: "dot" | "star" | "petal"
): AvatarDecoration {
    return {
        id: `recap-${archetype}`,
        label,
        width: 0.095,
        glow: from,
        earned: true,
        layers: [
            { kind: "ring", at: 0.45, thickness: 0.035, colors: [from, to], opacity: 0.7 },
            { kind: "arc", at: 0.45, thickness: 0.045, colors: [to, from], sweep: 90, spin: 9 },
            {
                kind: "orbit",
                shape,
                at: 0.455,
                size: 0.05,
                count: 4,
                colors: ["#ffffff", to],
                twinkle: 3
            }
        ]
    };
}

/**
 * The gallery.
 *
 * Every one of them is free and available to everybody, except the `earned` ones
 * a year in review unlocks: there is nothing here to buy.
 *
 * The seven ids at the top are the ones profiles already hold, so they keep
 * their names and are only drawn better. An id withdrawn from this list stops
 * being drawn everywhere at once - see `readProfileStyle`.
 */
export const AVATAR_DECORATIONS: readonly AvatarDecoration[] = [
    {
        id: "aurora",
        label: "Aurora",
        width: 0.09,
        glow: "#5b8def",
        layers: [
            {
                kind: "ring",
                at: 0.45,
                thickness: 0.035,
                colors: ["#3fd0c9", "#a06bff"],
                opacity: 0.5
            },
            {
                kind: "arc",
                at: 0.45,
                thickness: 0.045,
                colors: ["#5b8def", "#a06bff"],
                sweep: 110,
                spin: 6
            }
        ]
    },
    {
        id: "ember",
        label: "Ember",
        width: 0.09,
        glow: "#ff7043",
        layers: [
            {
                kind: "ring",
                at: 0.45,
                thickness: 0.05,
                colors: ["#ff9a3c", "#ff5a5f"],
                dash: [0.07, 0.05],
                spin: 12
            },
            {
                kind: "orbit",
                shape: "star",
                at: 0.455,
                size: 0.05,
                count: 3,
                colors: ["#ffcc66"],
                twinkle: 3
            }
        ]
    },
    {
        id: "frost",
        label: "Frost",
        width: 0.095,
        glow: "#8fd8ff",
        layers: [
            { kind: "ring", at: 0.478, thickness: 0.014, colors: ["#c7ecff"], opacity: 0.75 },
            { kind: "ring", at: 0.44, thickness: 0.03, colors: ["#8fd8ff", "#c7ecff"] },
            // The frost itself. Six of them, turning slowly the other way from
            // the shorter arc above, so the two read as separate things rather
            // than as one thick ring.
            {
                kind: "orbit",
                shape: "star",
                at: 0.462,
                size: 0.06,
                count: 6,
                colors: ["#ffffff", "#c7ecff"],
                twinkle: 3.6,
                spin: -40
            },
            {
                kind: "arc",
                at: 0.478,
                thickness: 0.02,
                colors: ["#ffffff", "#8fd8ff"],
                sweep: 70,
                start: 300,
                spin: 26
            }
        ]
    },
    {
        id: "gold",
        label: "Gold",
        width: 0.08,
        layers: [
            { kind: "ring", at: 0.482, thickness: 0.014, colors: ["#f4dc9a"], opacity: 0.85 },
            { kind: "ring", at: 0.445, thickness: 0.036, colors: ["#e8c26a", "#b8862b"] },
            {
                kind: "orbit",
                shape: "dot",
                at: 0.463,
                size: 0.022,
                count: 8,
                colors: ["#f4dc9a"],
                opacity: 0.9
            }
        ]
    },
    {
        id: "moss",
        label: "Moss",
        width: 0.09,
        layers: [
            { kind: "ring", at: 0.443, thickness: 0.026, colors: ["#3f8f5b", "#7bc47f"] },
            {
                kind: "orbit",
                shape: "petal",
                at: 0.468,
                size: 0.055,
                count: 10,
                colors: ["#7bc47f", "#3f8f5b"]
            }
        ]
    },
    {
        id: "rose",
        label: "Rose",
        width: 0.08,
        glow: "#ff7fb2",
        layers: [
            { kind: "ring", at: 0.448, thickness: 0.03, colors: ["#ff9ec4", "#d94f8a"] },
            {
                kind: "orbit",
                shape: "dot",
                at: 0.476,
                size: 0.028,
                count: 6,
                colors: ["#ffc0d8"],
                spin: 18
            }
        ]
    },
    {
        id: "ink",
        label: "Ink",
        width: 0.095,
        layers: [
            {
                kind: "ring",
                at: 0.482,
                thickness: 0.01,
                colors: ["#7b8598"],
                dash: [0.012, 0.03],
                opacity: 0.7
            },
            { kind: "ring", at: 0.462, thickness: 0.022, colors: ["#4a4f5a", "#20242c"] },
            { kind: "ring", at: 0.436, thickness: 0.02, colors: ["#20242c"] },
            // Four beads at the quarters, which is what turns two gray rings
            // into something somebody chose rather than a default border.
            {
                kind: "orbit",
                shape: "dot",
                at: 0.462,
                size: 0.05,
                count: 4,
                colors: ["#c9ced8", "#4a4f5a"]
            }
        ]
    },
    {
        id: "orbit",
        label: "Orbit",
        width: 0.095,
        glow: "#5b8def",
        layers: [
            { kind: "ring", at: 0.478, thickness: 0.008, colors: ["#5b8def"], opacity: 0.35 },
            { kind: "ring", at: 0.44, thickness: 0.008, colors: ["#a06bff"], opacity: 0.3 },
            // Two moons on two paths, turning at different speeds and opposite
            // ways. One dot on one circle was a loading spinner.
            {
                kind: "orbit",
                shape: "dot",
                at: 0.47,
                size: 0.05,
                count: 1,
                colors: ["#8fd8ff"],
                spin: 5
            },
            {
                kind: "orbit",
                shape: "dot",
                at: 0.44,
                size: 0.038,
                count: 1,
                colors: ["#c9a6ff"],
                spin: -8
            },
            {
                kind: "orbit",
                shape: "star",
                at: 0.462,
                size: 0.04,
                count: 3,
                colors: ["#ffffff"],
                opacity: 0.8,
                twinkle: 2.8
            }
        ]
    },
    {
        id: "pulse",
        label: "Pulse",
        width: 0.1,
        glow: "#3fd0c9",
        layers: [
            { kind: "ring", at: 0.445, thickness: 0.03, colors: ["#3fd0c9", "#134e5e"] },
            {
                kind: "ring",
                at: 0.486,
                thickness: 0.014,
                colors: ["#3fd0c9"],
                opacity: 0.7,
                pulse: 3.2
            },
            // A second wave, half a cycle behind the first: one ring breathing
            // is a ring, two are a signal going out.
            {
                kind: "ring",
                at: 0.466,
                thickness: 0.01,
                colors: ["#8ff0ea"],
                opacity: 0.55,
                pulse: 1.6
            },
            {
                kind: "arc",
                at: 0.466,
                thickness: 0.026,
                colors: ["#8ff0ea", "#3fd0c9"],
                sweep: 90,
                spin: 4
            }
        ]
    },
    {
        id: "circuit",
        label: "Circuit",
        width: 0.1,
        glow: "#3fd0c9",
        layers: [
            {
                kind: "ring",
                at: 0.484,
                thickness: 0.014,
                colors: ["#3fd0c9"],
                dash: [0.03, 0.03],
                opacity: 0.75,
                spin: 20
            },
            {
                kind: "ring",
                at: 0.443,
                thickness: 0.028,
                colors: ["#134e5e", "#3fd0c9"],
                dash: [0.1, 0.04],
                spin: -14
            },
            // The nodes the traces run between, and one bright packet moving
            // along them. Dashes alone read as a stitched border.
            {
                kind: "orbit",
                shape: "dot",
                at: 0.463,
                size: 0.036,
                count: 6,
                colors: ["#3fd0c9", "#134e5e"],
                opacity: 0.9,
                spin: 20
            },
            {
                kind: "orbit",
                shape: "dot",
                at: 0.463,
                size: 0.05,
                count: 1,
                colors: ["#c7fffb"],
                spin: -6
            }
        ]
    },
    {
        id: "nova",
        label: "Nova",
        width: 0.09,
        glow: "#a06bff",
        layers: [
            {
                kind: "ring",
                at: 0.448,
                thickness: 0.028,
                colors: ["#a06bff", "#ff9ec4"],
                opacity: 0.75
            },
            {
                kind: "orbit",
                shape: "star",
                at: 0.47,
                size: 0.06,
                count: 4,
                colors: ["#ffffff", "#ffc0d8"],
                twinkle: 2.4
            }
        ]
    },
    {
        id: "bloom",
        label: "Bloom",
        width: 0.095,
        layers: [
            { kind: "ring", at: 0.428, thickness: 0.02, colors: ["#d94f8a"], opacity: 0.8 },
            {
                kind: "orbit",
                shape: "petal",
                at: 0.462,
                size: 0.06,
                count: 8,
                colors: ["#ff9ec4", "#a06bff"],
                spin: 30
            }
        ]
    },
    {
        id: "eclipse",
        label: "Eclipse",
        width: 0.1,
        glow: "#e8c26a",
        layers: [
            { kind: "ring", at: 0.462, thickness: 0.016, colors: ["#4d5561"], opacity: 0.6 },
            {
                kind: "arc",
                at: 0.462,
                thickness: 0.048,
                colors: ["#e8c26a", "#b8862b"],
                sweep: 220,
                start: 200
            },
            // The corona: a thin bright edge outside the dark ring, and the
            // handful of stars a covered sun makes visible. Without them this
            // was a gold arc on a gray circle.
            {
                kind: "arc",
                at: 0.488,
                thickness: 0.008,
                colors: ["#fff3cf"],
                sweep: 250,
                start: 190,
                opacity: 0.75
            },
            {
                kind: "orbit",
                shape: "star",
                at: 0.47,
                size: 0.045,
                count: 4,
                colors: ["#ffffff", "#c9ced8"],
                opacity: 0.85,
                twinkle: 4
            }
        ]
    },
    {
        id: "tide",
        label: "Tide",
        width: 0.09,
        glow: "#3c8ce7",
        layers: [
            {
                kind: "arc",
                at: 0.468,
                thickness: 0.028,
                colors: ["#8fd8ff", "#3c8ce7"],
                sweep: 140,
                spin: 8
            },
            {
                kind: "arc",
                at: 0.432,
                thickness: 0.028,
                colors: ["#3c8ce7", "#134e5e"],
                sweep: 140,
                start: 180,
                spin: -8
            }
        ]
    },

    // ---------------------------------------------------------------------
    // Worn
    //
    // Not rings. Things sitting on somebody's head, which is a different kind of
    // ornament and needed a different kind of layer - see `art`. Drawn here as
    // shapes and coordinates for the same reason the rings are parameters: no
    // file to fetch, nothing to go missing behind a proxy, nothing to license,
    // and adding one is a line in a list.
    //
    // The band is drawn OUTSIDE the face (see `Avatar`), so the picture is
    // never made smaller by wearing one and these sit above the head rather than
    // over the top of it. In this box the face fills the middle and the band is
    // the ring around it: at a width of 0.12 the face reaches to about r 40 of
    // 50, so anything above y 10 is clear of it and anything below is on it.
    //
    // They stir only under a pointer. Thirty faces in a list all twitching on
    // their own timers is a list nobody can read down; the same thirty waking one
    // at a time as somebody moves across them is the charm.
    // ---------------------------------------------------------------------
    {
        id: "cat",
        label: "Cat ears",
        width: 0.12,
        layers: [
            {
                kind: "art",
                // Two ears on the crown and nothing else. A whole animal at the
                // size a face is drawn in a member list is a smudge with a tail;
                // two triangles at the right angle read as a cat at twenty
                // pixels, which is the size that has to work.
                bounds: [0.16, 0.0, 0.68, 0.34],
                front: true,
                wake: 1.6,
                motion: "sway",
                marks: [
                    // Left ear. Set at an angle rather than upright: an ear that
                    // stands straight up reads as a horn.
                    { shape: "path", d: "M 22 34 L 27 6 L 48 24 Z", fill: "#f2a25c" },
                    { shape: "path", d: "M 27 31 L 30 14 L 41 25 Z", fill: "#f7c0ad" },
                    // Right ear, mirrored about the middle.
                    { shape: "path", d: "M 78 34 L 73 6 L 52 24 Z", fill: "#f2a25c" },
                    { shape: "path", d: "M 73 31 L 70 14 L 59 25 Z", fill: "#f7c0ad" },
                    // A whisker of shadow where each meets the head, so they sit
                    // on it rather than float above it.
                    {
                        shape: "path",
                        d: "M 23 33 Q 35 29 47 25",
                        stroke: "#d18341",
                        opacity: 0.33,
                        width: 1.6
                    },
                    {
                        shape: "path",
                        d: "M 77 33 Q 65 29 53 25",
                        stroke: "#d18341",
                        opacity: 0.33,
                        width: 1.6
                    }
                ]
            }
        ],
        glow: "#f2a25c"
    },
    {
        id: "horns",
        label: "Horns",
        width: 0.12,
        layers: [
            {
                kind: "art",
                bounds: [0.14, 0.0, 0.72, 0.32],
                front: true,
                wake: 2.6,
                motion: "sway",
                marks: [
                    // Curved, and thickest where they leave the head. A horn of
                    // even width is a spike.
                    {
                        shape: "path",
                        d: "M 26 32 C 16 24 14 12 20 4 C 26 12 30 22 34 27 Z",
                        fill: "#c0403f"
                    },
                    {
                        shape: "path",
                        d: "M 74 32 C 84 24 86 12 80 4 C 74 12 70 22 66 27 Z",
                        fill: "#c0403f"
                    },
                    {
                        shape: "path",
                        d: "M 24 27 C 19 21 18 14 21 9",
                        stroke: "#8f2726",
                        width: 1.4
                    },
                    {
                        shape: "path",
                        d: "M 76 27 C 81 21 82 14 79 9",
                        stroke: "#8f2726",
                        width: 1.4
                    }
                ]
            }
        ],
        glow: "#c0403f"
    },
    {
        id: "wings",
        label: "Wings",
        // A wider band than anything else here, and that is the whole fix. At
        // the width the rings use, everything drawn sits over the photograph -
        // so a pair of wings was a pair of shapes across somebody's face rather
        // than a pair of wings beside it. The band is drawn outside the picture,
        // so asking for more of it costs nothing but the room it takes.
        width: 0.2,
        layers: [
            {
                kind: "art",
                // Out past the edge on both sides. The face fills a circle of
                // radius 30 in this box, so anything left of x 20 or right of
                // x 80 is clear of it: the wing bodies live there and only
                // their roots reach in far enough to look attached.
                bounds: [0.0, 0.28, 1.0, 0.28],
                front: true,
                opacity: 0.97,
                wake: 3,
                motion: "bob",
                marks: [
                    {
                        shape: "path",
                        d: "M 30 34 C 17 30 6 37 1 49 C 9 44 15 44 20 50 C 20 43 24 37 30 34 Z",
                        fill: "#eef3ff",
                        stroke: "#bfcde9",
                        width: 1
                    },
                    {
                        shape: "path",
                        d: "M 70 34 C 83 30 94 37 99 49 C 91 44 85 44 80 50 C 80 43 76 37 70 34 Z",
                        fill: "#eef3ff",
                        stroke: "#bfcde9",
                        width: 1
                    },
                    // The feathers, as the lines between them. Two a side: three
                    // is a texture nobody can see at twenty pixels and one reads
                    // as a crease.
                    {
                        shape: "path",
                        d: "M 26 37 C 18 39 11 43 5 48",
                        stroke: "#bfcde9",
                        width: 0.9
                    },
                    {
                        shape: "path",
                        d: "M 27 42 C 21 43 16 46 13 50",
                        stroke: "#bfcde9",
                        width: 0.9
                    },
                    {
                        shape: "path",
                        d: "M 74 37 C 82 39 89 43 95 48",
                        stroke: "#bfcde9",
                        width: 0.9
                    },
                    {
                        shape: "path",
                        d: "M 73 42 C 79 43 84 46 87 50",
                        stroke: "#bfcde9",
                        width: 0.9
                    }
                ]
            }
        ],
        glow: "#dbe6ff"
    },
    {
        id: "flowers",
        label: "Flower crown",
        width: 0.14,
        layers: [
            {
                kind: "art",
                // Five blossoms following the curve of the head rather than sat
                // in a straight line across it, which is the difference between
                // a crown and a sticker.
                bounds: [0.1, 0.0, 0.8, 0.3],
                front: true,
                wake: 2.8,
                motion: "sway",
                marks: [
                    {
                        shape: "path",
                        d: "M 20 24 C 26 19 34 17 41 18",
                        stroke: "#4f8f5b",
                        width: 2
                    },
                    {
                        shape: "path",
                        d: "M 80 24 C 74 19 66 17 59 18",
                        stroke: "#4f8f5b",
                        width: 2
                    },
                    {
                        shape: "ellipse",
                        cx: 32,
                        cy: 22,
                        rx: 5,
                        ry: 2.6,
                        rotate: -28,
                        fill: "#5fa86c"
                    },
                    {
                        shape: "ellipse",
                        cx: 68,
                        cy: 22,
                        rx: 5,
                        ry: 2.6,
                        rotate: 28,
                        fill: "#5fa86c"
                    },
                    // Left blossom.
                    { shape: "circle", cx: 19, cy: 19, r: 3.4, fill: "#ffc0d8" },
                    { shape: "circle", cx: 25, cy: 17, r: 3.4, fill: "#ffc0d8" },
                    { shape: "circle", cx: 25, cy: 23, r: 3.4, fill: "#ffc0d8" },
                    { shape: "circle", cx: 19, cy: 25, r: 3.4, fill: "#ffc0d8" },
                    { shape: "circle", cx: 22, cy: 21, r: 2.4, fill: "#f4dc9a" },
                    // Left inner.
                    { shape: "circle", cx: 32, cy: 11, r: 3.6, fill: "#fff3f7" },
                    { shape: "circle", cx: 39, cy: 10, r: 3.6, fill: "#fff3f7" },
                    { shape: "circle", cx: 39, cy: 17, r: 3.6, fill: "#fff3f7" },
                    { shape: "circle", cx: 32, cy: 18, r: 3.6, fill: "#fff3f7" },
                    { shape: "circle", cx: 35.5, cy: 14, r: 2.5, fill: "#f4dc9a" },
                    // Middle, and the largest, because that is where an eye goes.
                    { shape: "circle", cx: 45, cy: 8, r: 4, fill: "#ff9ec4" },
                    { shape: "circle", cx: 55, cy: 8, r: 4, fill: "#ff9ec4" },
                    { shape: "circle", cx: 46, cy: 15, r: 4, fill: "#ff9ec4" },
                    { shape: "circle", cx: 54, cy: 15, r: 4, fill: "#ff9ec4" },
                    { shape: "circle", cx: 50, cy: 11.5, r: 2.8, fill: "#f4dc9a" },
                    // Right inner.
                    { shape: "circle", cx: 68, cy: 11, r: 3.6, fill: "#fff3f7" },
                    { shape: "circle", cx: 61, cy: 10, r: 3.6, fill: "#fff3f7" },
                    { shape: "circle", cx: 61, cy: 17, r: 3.6, fill: "#fff3f7" },
                    { shape: "circle", cx: 68, cy: 18, r: 3.6, fill: "#fff3f7" },
                    { shape: "circle", cx: 64.5, cy: 14, r: 2.5, fill: "#f4dc9a" },
                    // Right blossom.
                    { shape: "circle", cx: 81, cy: 19, r: 3.4, fill: "#ffc0d8" },
                    { shape: "circle", cx: 75, cy: 17, r: 3.4, fill: "#ffc0d8" },
                    { shape: "circle", cx: 75, cy: 23, r: 3.4, fill: "#ffc0d8" },
                    { shape: "circle", cx: 81, cy: 25, r: 3.4, fill: "#ffc0d8" },
                    { shape: "circle", cx: 78, cy: 21, r: 2.4, fill: "#f4dc9a" }
                ]
            }
        ],
        glow: "#ff9ec4"
    },
    {
        id: "headphones",
        label: "Headphones",
        width: 0.16,
        layers: [
            {
                kind: "art",
                // The band arcs over the head and the cups sit past the edge of
                // it on both sides, which is where a real pair sits. Drawn as
                // one stroke rather than as a filled crescent: a crescent has to
                // be two arcs that agree, and they stop agreeing at 20 pixels.
                bounds: [0.04, 0.06, 0.92, 0.62],
                front: true,
                wake: 2.4,
                motion: "bob",
                marks: [
                    {
                        shape: "path",
                        d: "M 9 54 C 9 22 30 8 50 8 C 70 8 91 22 91 54",
                        stroke: "#2c313c",
                        width: 7
                    },
                    {
                        shape: "path",
                        d: "M 13 46 C 15 26 31 14 50 14 C 69 14 85 26 87 46",
                        stroke: "#59606f",
                        width: 2
                    },
                    // The cups. Rounded, and deeper than they are wide, or they
                    // read as buttons stuck to the side of somebody's head.
                    {
                        shape: "path",
                        d: "M 4 50 C 4 45 8 42 12 42 C 16 42 20 45 20 50 L 20 62 C 20 67 16 70 12 70 C 8 70 4 67 4 62 Z",
                        fill: "#2c313c"
                    },
                    {
                        shape: "path",
                        d: "M 96 50 C 96 45 92 42 88 42 C 84 42 80 45 80 50 L 80 62 C 80 67 84 70 88 70 C 92 70 96 67 96 62 Z",
                        fill: "#2c313c"
                    },
                    {
                        shape: "ellipse",
                        cx: 12,
                        cy: 56,
                        rx: 4.4,
                        ry: 8,
                        fill: "#5b8def",
                        opacity: 0.9
                    },
                    {
                        shape: "ellipse",
                        cx: 88,
                        cy: 56,
                        rx: 4.4,
                        ry: 8,
                        fill: "#5b8def",
                        opacity: 0.9
                    },
                    { shape: "path", d: "M 8 48 C 8 52 8 58 9 63", stroke: "#7b8598", width: 1.4 },
                    {
                        shape: "path",
                        d: "M 92 48 C 92 52 92 58 91 63",
                        stroke: "#7b8598",
                        width: 1.4
                    }
                ]
            }
        ],
        glow: "#5b8def"
    },
    {
        id: "halo",
        label: "Halo",
        width: 0.13,
        layers: [
            {
                kind: "art",
                // Flat, wide and above the head, which is what makes a circle
                // read as a ring seen edge-on rather than as a bubble drawn
                // around somebody.
                bounds: [0.2, 0.0, 0.6, 0.22],
                front: true,
                wake: 3.4,
                motion: "bob",
                marks: [
                    {
                        shape: "ellipse",
                        cx: 50,
                        cy: 11,
                        rx: 27,
                        ry: 7.5,
                        stroke: "#f4dc9a",
                        width: 6,
                        opacity: 0.35
                    },
                    {
                        shape: "ellipse",
                        cx: 50,
                        cy: 11,
                        rx: 27,
                        ry: 7.5,
                        stroke: "#e8c26a",
                        width: 3.4
                    },
                    {
                        shape: "ellipse",
                        cx: 50,
                        cy: 9.6,
                        rx: 25,
                        ry: 6.2,
                        stroke: "#fff3cf",
                        width: 1.2,
                        opacity: 0.9
                    },
                    { shape: "circle", cx: 24, cy: 6, r: 1.6, fill: "#fff3cf" },
                    { shape: "circle", cx: 74, cy: 17, r: 1.4, fill: "#fff3cf" },
                    { shape: "circle", cx: 62, cy: 3, r: 1.2, fill: "#fff3cf" }
                ]
            }
        ],
        glow: "#f4dc9a"
    },
    {
        id: "crown",
        label: "Crown",
        width: 0.14,
        layers: [
            {
                kind: "art",
                // Three points and a band. The middle one taller, because a
                // crown with three equal points is a fence.
                bounds: [0.16, 0.0, 0.68, 0.32],
                front: true,
                wake: 2.2,
                motion: "sway",
                marks: [
                    {
                        shape: "path",
                        d: "M 20 27 L 24 8 L 35 19 L 50 3 L 65 19 L 76 8 L 80 27 Z",
                        fill: "#e8c26a",
                        stroke: "#b8862b",
                        width: 1.2
                    },
                    {
                        shape: "path",
                        d: "M 19 26 L 81 26 L 81 32 L 19 32 Z",
                        fill: "#d1a441",
                        stroke: "#b8862b",
                        width: 1
                    },
                    { shape: "circle", cx: 50, cy: 29, r: 2.6, fill: "#ff5a5f" },
                    { shape: "circle", cx: 33, cy: 29, r: 2, fill: "#3fd0c9" },
                    { shape: "circle", cx: 67, cy: 29, r: 2, fill: "#3fd0c9" },
                    // The light on the tips, so the gold has a direction.
                    { shape: "circle", cx: 24, cy: 8, r: 2.2, fill: "#fff3cf" },
                    { shape: "circle", cx: 50, cy: 3.4, r: 2.6, fill: "#fff3cf" },
                    { shape: "circle", cx: 76, cy: 8, r: 2.2, fill: "#fff3cf" }
                ]
            }
        ],
        glow: "#e8c26a"
    },
    recapDecoration("connector", "Constellation", "#4f8cff", "#3fd0c9", "dot"),
    recapDecoration("voice", "Resonance", "#ff6fae", "#a06bff", "dot"),
    recapDecoration("builder", "Launch", "#ff9a3c", "#ffd166", "star"),
    recapDecoration("finisher", "Laurel", "#4cc38a", "#c7f464", "petal"),
    recapDecoration("player", "High score", "#8b5cf6", "#22d3ee", "star"),
    recapDecoration("explorer", "Compass", "#f4b740", "#ff6b6b", "star")
];

/**
 * How far out and how far in a layer reaches, as fractions of the face's width.
 *
 * The one thing a decoration must not do is escape the band reserved for it: a
 * ring wider than its `width` covers the picture, and one wider than half the
 * face is drawn outside the box the layout gave it and is cut in half by the
 * first panel it scrolls inside. Written out here so the catalog can be
 * checked rather than eyeballed - see the test beside this file.
 */
export function layerReach(layer: DecorationLayer): {
    readonly outer: number;
    readonly inner: number;
} {
    // A drawing is a box rather than a radius, so its reach is how far its
    // corners are from the middle. The near corner can be well inside the band -
    // that is what `front` is for - and the far one is what must not leave the
    // square.
    if (layer.kind === "art") {
        const [x, y, width, height] = layer.bounds;
        const corners = [
            [x, y],
            [x + width, y],
            [x, y + height],
            [x + width, y + height]
        ];
        const spans = corners.map(([px = 0, py = 0]) => Math.hypot(px - 0.5, py - 0.5));
        return { outer: Math.max(...spans), inner: Math.min(...spans) };
    }
    const half = layer.kind === "orbit" ? layer.size / 2 : layer.thickness / 2;
    return { outer: layer.at + half, inner: layer.at - half };
}

/**
 * A dash pattern stretched so a whole number of them goes round the circle.
 *
 * A dashed ring is drawn from one point and painted round; if the pattern does
 * not divide the circumference, the last dash meets the first as a stub, and
 * that seam is the one place on the ring the eye lands. Worse on a ring that
 * turns, where the flaw is carried round and round in front of the reader.
 *
 * So the pattern is nudged rather than the ring: the closest whole number of
 * repeats is chosen and the dash and the gap are scaled to fit it exactly. The
 * dash asked for in the catalog is what it looks like, not what it measures.
 */
export function fittedDash(
    dash: readonly [number, number],
    radius: number
): readonly [number, number] {
    const circumference = 2 * Math.PI * radius;
    const pattern = dash[0] + dash[1];
    if (pattern <= 0 || circumference <= 0) return dash;
    const repeats = Math.max(1, Math.round(circumference / pattern));
    const scale = circumference / (repeats * pattern);
    return [dash[0] * scale, dash[1] * scale];
}

/** Every color a decoration paints with, so they can all be checked at once. */
export function decorationColors(decoration: AvatarDecoration): readonly string[] {
    const colors = decoration.layers.flatMap((layer) =>
        layer.kind === "art"
            ? layer.marks.flatMap((mark) =>
                  [mark.fill, mark.stroke].filter((c): c is string => !!c)
              )
            : [...layer.colors]
    );
    return decoration.glow ? [...colors, decoration.glow] : colors;
}

/** Whether anything in a decoration moves. What the picker says out loud, so
 *  somebody who does not want movement can pick without trying each one. */
export function decorationMoves(decoration: AvatarDecoration): boolean {
    return decoration.layers.some(
        (layer) =>
            ("spin" in layer && layer.spin !== undefined) ||
            ("twinkle" in layer && layer.twinkle !== undefined) ||
            ("pulse" in layer && layer.pulse !== undefined) ||
            // Counted, even though it only stirs under a pointer. Somebody who
            // turns movement off is telling the product they do not want to be
            // surprised by it, and "only when you touch it" is still a surprise.
            ("wake" in layer && layer.wake !== undefined)
    );
}

/**
 * Where the glyphs of an orbit sit, as offsets from the middle of the face in
 * fractions of its width.
 *
 * From the top and clockwise, because that is where the eye starts and a single
 * bead parked at three o'clock looks like a mistake. Fractions rather than
 * coordinates so whatever draws them owns its own units.
 */
export function orbitPoints(
    count: number,
    at: number
): readonly { readonly x: number; readonly y: number }[] {
    const points: { x: number; y: number }[] = [];
    for (let index = 0; index < count; index += 1) {
        const angle = (index / count) * Math.PI * 2 - Math.PI / 2;
        points.push({ x: at * Math.cos(angle), y: at * Math.sin(angle) });
    }
    return points;
}

/**
 * The plate a name is drawn on in a list.
 *
 * Two colors and an angle, plus whether the text on it wants to be dark - which
 * is a decision rather than a calculation, because contrast against a gradient
 * depends on where the letters land on it.
 */
export interface Nameplate {
    readonly id: string;
    readonly label: string;
    readonly from: string;
    readonly to: string;
    readonly angle: number;
}

/**
 * The plates, every one of which can carry text.
 *
 * Four of these could not. A plate is a gradient and a row is two lines - the
 * name, and under it whatever that row says next - so the letters land on the
 * light end as well as the dark one, and at the light end of Tide, Ember, Moss
 * and Rose neither white nor near-black cleared the readable floor. Rose was the
 * worst of them: the best either ink could do on `#ff9ec4` was 2.2:1, which is a
 * status line nobody can read.
 *
 * So the light stops were brought down until white clears 4.5:1 across the whole
 * sweep, which is the same measure a browser's accessibility panel reports.
 * The hues are the hues they were - this is the same seven plates, a shade
 * deeper at one end - and `contrast.test.ts` is what stops the next one being
 * added by eye. `dark` is gone with them: which ink to write in is measured from
 * the colors now (see `inkFor`) rather than declared once against a preview.
 */
export const NAMEPLATES: readonly Nameplate[] = [
    { id: "dusk", label: "Dusk", from: "#3b2f63", to: "#7b4397", angle: 100 },
    { id: "tide", label: "Tide", from: "#134d5d", to: "#3276c2", angle: 100 },
    { id: "ember", label: "Ember", from: "#7a2d1f", to: "#be5525", angle: 100 },
    { id: "moss", label: "Moss", from: "#1b462e", to: "#468052", angle: 100 },
    { id: "slate", label: "Slate", from: "#2b2f36", to: "#4d5561", angle: 100 },
    { id: "gold", label: "Gold", from: "#b8862b", to: "#f4dc9a", angle: 100 },
    { id: "rose", label: "Rose", from: "#6c243f", to: "#9e627a", angle: 100 }
];

/**
 * What is done to the card itself.
 *
 * Discord keeps effects and frames apart. Here they are one choice, because they
 * are one question - what this card does that a plain one does not - and two
 * separate pickers would let somebody pick a combination that fights itself
 * without ever having been asked to look at the two together.
 *
 * `sheen` is a slow band of light across the top; `frame` is a colored edge on
 * the card. An entry may carry either or both.
 */
export interface ProfileEffect {
    readonly id: string;
    readonly label: string;
    readonly sheen?: string;
    readonly frame?: { readonly from: string; readonly to: string };
}

export const PROFILE_EFFECTS: readonly ProfileEffect[] = [
    { id: "sheen", label: "Sheen", sheen: "#ffffff" },
    { id: "halo", label: "Halo", sheen: "#a06bff", frame: { from: "#a06bff", to: "#5b8def" } },
    { id: "gilded", label: "Gilded", frame: { from: "#e8c26a", to: "#b8862b" } },
    {
        id: "current",
        label: "Current",
        sheen: "#3fd0c9",
        frame: { from: "#3fd0c9", to: "#134e5e" }
    },
    { id: "coal", label: "Coal", frame: { from: "#4d5561", to: "#20242c" } }
];

/**
 * A name painted the way its owner chose, rather than the way a catalog did.
 *
 * The catalog below came first and is still here, because profiles hold its
 * ids. What it could not do is the thing people actually asked for: their own
 * colors, and something other than a gradient. So a name style is now either
 * one of those ids or a composed value, and which it is is decided by whether
 * there is a separator in it - the same trick the banner uses, for the same
 * reason. One column, one value, read and written whole, and a new effect is an
 * arm in a parser rather than a migration on a table every account has a row in.
 *
 * Deliberately still small. A name appears in a hundred places its owner does
 * not control, so what this can change is the paint and the letterforms and
 * nothing else - no size, no weight beyond what an effect needs to exist, no
 * face that would make one row of a list taller than the others. A name bigger
 * than everybody else's is not personalization, it is a fight over a column, and
 * the person who loses it is whoever is reading.
 */
export const NAME_EFFECTS = [
    // No paint at all. Not the absence of a style: it is how somebody wears the
    // letterforms without the colors, which is a thing people want and which
    // the effect list has to be able to say, or else choosing a face would
    // silently paint their name blue as well.
    "plain",
    "solid",
    "gradient",
    "neon",
    "toon",
    "pop",
    "gummy",
    "prism"
] as const;

export type NameEffect = (typeof NAME_EFFECTS)[number];

/** Whether an effect puts any color on the letters at all. */
export function effectTakesColor(effect: NameEffect): boolean {
    return effect !== "plain";
}

/**
 * The letterforms on offer.
 *
 * These are real faces, checked into the repository and served from here - not
 * "whatever the machine has under `ui-rounded`", which is how this started and
 * which meant that four of the five choices were the same grotesque with a
 * different fallback and the fifth was small capitals. A picker where the
 * options are indistinguishable is a picker nobody uses twice.
 *
 * Nothing is fetched from a font service. A build has to work with no network,
 * and a request per visitor to a third party is a record of who uses this
 * instance kept somewhere the operator does not control - the same rule the
 * interface face already follows. See `apps/web/src/fonts/NOTICE.md`.
 *
 * They cost nothing until they are used. Each is declared but not preloaded, so
 * the browser fetches a face the first time a name on the screen is actually set
 * in it: somebody whose colleagues all use the default downloads none of them.
 *
 * `sans`, `mono` and `caps` are the three that need no file - the interface face,
 * its mono companion, and a real typographic variation of the face already
 * loaded.
 */
export const NAME_FONTS = [
    "sans",
    "caps",
    "serif",
    "mono",
    "rounded",
    "hand",
    "comic",
    "script",
    "block",
    "bubble",
    "techno",
    "pixel"
] as const;

export type NameFont = (typeof NAME_FONTS)[number];

export interface NameLook {
    readonly effect: NameEffect;
    readonly font: NameFont;
    /** One color for most effects, two for the ones that run between them.
     *  Always at least one; the second is optional everywhere. */
    readonly colors: readonly string[];
    /** Whether the paint walks across the letters. A property of the effect
     *  rather than a choice, so it cannot be asked for on one that would jump. */
    readonly moving: boolean;
}

/** Whether an effect runs between two colors or paints with one. */
export function effectTakesTwo(effect: NameEffect): boolean {
    return effect === "gradient" || effect === "gummy" || effect === "prism";
}

/** How a composed value is written. Effect, letterforms, then the colors. */
export function writeNameLook(look: NameLook): string {
    const colors = effectTakesTwo(look.effect) ? look.colors.slice(0, 2) : look.colors.slice(0, 1);
    return [look.effect, look.font, ...colors].join(":");
}

/**
 * A stored value as a look, whichever of the two shapes it is in.
 *
 * Null for anything that is neither - a catalog id that has been withdrawn, a
 * color that is not one, an effect from a version that is not this one. A name
 * that cannot be read is drawn plain, which is what it was drawn as before
 * anybody chose anything.
 */
export function nameLookOf(value: string | null | undefined): NameLook | null {
    if (!value) return null;
    if (!value.includes(":")) {
        const entry = pick(NAME_STYLES, value);
        if (!entry) return null;
        // The catalog as a look: the gradients it always was, and the walk it
        // always had.
        return {
            effect: entry.moving ? "prism" : "gradient",
            font: "sans",
            colors: entry.colors,
            moving: entry.moving === true
        };
    }
    const [effect, font, ...colors] = value.split(":");
    if (!NAME_EFFECTS.includes(effect as NameEffect)) return null;
    if (!NAME_FONTS.includes(font as NameFont)) return null;
    const read = colors
        .map((color) => readHex(color))
        .filter((color): color is string => color !== null);
    if (read.length === 0) return null;
    return {
        effect: effect as NameEffect,
        font: font as NameFont,
        colors: effectTakesTwo(effect as NameEffect) ? read.slice(0, 2) : read.slice(0, 1),
        // Only the one that was built to come back to where it began. Every
        // other effect is a still picture, and a still picture that animates is
        // a name that flickers in every list its owner appears in.
        moving: effect === "prism"
    };
}

/**
 * How the display name is painted.
 *
 * A name is the one piece of somebody's profile that appears in a hundred places
 * they do not control, so the catalog here is deliberately quiet: two colors
 * across the letters, at most. Nothing here changes the weight, the size or the
 * face - a name that is bigger than everybody else's in a list is not
 * personalization, it is a fight over a column.
 */
export interface NameStyle {
    readonly id: string;
    readonly label: string;
    /** The stops, in order. Two for a still name; three or more for one that
     *  moves, and then the last has to be the first again - see `moving`. */
    readonly colors: readonly string[];
    /**
     * Whether the colors walk across the letters.
     *
     * The walk is one tile of the gradient per cycle, so the frame it ends on is
     * the frame it started from and there is no moment where it snaps back. That
     * only holds while the last color equals the first, which is why the two
     * live together and why the test beside this file checks it: a moving name
     * that jumps is a name that looks broken several times a minute, in every
     * list its owner appears in.
     */
    readonly moving?: boolean;
}

export const NAME_STYLES: readonly NameStyle[] = [
    { id: "aurora", label: "Aurora", colors: ["#3fd0c9", "#a06bff"] },
    { id: "ember", label: "Ember", colors: ["#ffcc66", "#ff5a5f"] },
    { id: "tide", label: "Tide", colors: ["#8fd8ff", "#3c8ce7"] },
    { id: "moss", label: "Moss", colors: ["#a8e06b", "#3f8f5b"] },
    { id: "gold", label: "Gold", colors: ["#f4dc9a", "#c99a2e"] },
    { id: "rose", label: "Rose", colors: ["#ffc0d8", "#d94f8a"] },
    {
        id: "flow",
        label: "Flow",
        colors: ["#3fd0c9", "#5b8def", "#a06bff", "#3fd0c9"],
        moving: true
    },
    {
        id: "blaze",
        label: "Blaze",
        colors: ["#ffcc66", "#ff5a5f", "#ff9a3c", "#ffcc66"],
        moving: true
    },
    {
        id: "prism",
        label: "Prism",
        colors: ["#8fd8ff", "#a06bff", "#ff9ec4", "#8fd8ff"],
        moving: true
    },
    {
        id: "shimmer",
        label: "Shimmer",
        colors: ["#f4dc9a", "#c99a2e", "#fff3cf", "#f4dc9a"],
        moving: true
    }
];

function pick<T extends { readonly id: string }>(catalogue: readonly T[], id: unknown): T | null {
    if (typeof id !== "string") return null;
    return catalogue.find((entry) => entry.id === id) ?? null;
}

export function decorationOf(id: unknown): AvatarDecoration | null {
    return pick(AVATAR_DECORATIONS, id);
}

export function nameplateOf(id: unknown): Nameplate | null {
    return pick(NAMEPLATES, id);
}

export function effectOf(id: unknown): ProfileEffect | null {
    return pick(PROFILE_EFFECTS, id);
}

export function nameStyleOf(id: unknown): NameStyle | null {
    return pick(NAME_STYLES, id);
}

/**
 * A stored row as a style, with every choice checked against the catalog it
 * came from.
 *
 * An id that is no longer in a catalog is dropped rather than kept: an entry
 * withdrawn - because it rendered badly, or because it was a mistake - has to
 * stop being drawn everywhere at once, and a row still naming it would otherwise
 * be a decoration nothing knows how to draw and something has to guess about.
 */
export function readProfileStyle(
    row:
        | {
              readonly banner?: unknown;
              readonly decoration?: unknown;
              readonly nameplate?: unknown;
              readonly effect?: unknown;
              readonly nameStyle?: unknown;
          }
        | null
        | undefined
): ProfileStyle {
    if (!row) return NO_PROFILE_STYLE;
    return {
        banner: readFill(row.banner),
        decoration: decorationOf(row.decoration)?.id ?? null,
        nameplate: nameplateOf(row.nameplate)?.id ?? null,
        effect: effectOf(row.effect)?.id ?? null,
        // Kept as it was written rather than reduced to a catalog id: a
        // composed look IS the value, and there is no id to reduce it to. Read
        // through the same function that decides whether it is one, so nothing
        // reaches a `style` attribute without having been recognized.
        nameStyle:
            typeof row.nameStyle === "string" && nameLookOf(row.nameStyle) ? row.nameStyle : null
    };
}

/** Whether a style says anything at all. A row of nulls is one more row and one
 *  more thing to send; nothing draws differently for it. */
export function styleIsPlain(style: ProfileStyle): boolean {
    return (
        style.banner === null &&
        style.decoration === null &&
        style.nameplate === null &&
        style.effect === null &&
        style.nameStyle === null
    );
}
