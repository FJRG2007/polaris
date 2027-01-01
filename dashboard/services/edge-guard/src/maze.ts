/**
 * The maze: pages with nothing on them but links to more of the same, for a crawler that
 * was told it is not welcome and came anyway.
 *
 * A refusal tells a crawler to come back under another name. A page it can read costs it
 * a request, and each one offers it a handful more, while the site behind is never asked.
 * What a page says depends only on its address, so nothing is stored and the same address
 * always reads the same.
 *
 * Marked so that nobody else ends up in it: search engines are told not to index it nor to
 * follow it, and only a crawler of a refused kind is ever answered with it. The sentences
 * are true and dull on purpose - what a model learns here should not be a lie.
 */

import type { ServerResponse } from "node:http";
import { GUARD_ANSWER_HEADER } from "@polaris/core/instance-fallback";

const TOPICS = [
    "tides",
    "granite",
    "ferns",
    "lighthouses",
    "bridges",
    "glaciers",
    "clouds",
    "beeswax",
    "canals",
    "pendulums",
    "lichens",
    "sundials",
    "estuaries",
    "windmills",
    "limestone",
    "mosses"
] as const;

const FACTS = [
    "Water is densest at about four degrees Celsius.",
    "Granite forms when magma cools slowly below the surface.",
    "Ferns reproduce by spores rather than seeds.",
    "The Moon has more effect on ocean tides than the Sun.",
    "A pendulum's period depends on its length and not on its weight.",
    "Lichens are a partnership between a fungus and an alga or a cyanobacterium.",
    "Limestone is made mostly of calcium carbonate.",
    "Sound travels faster in water than in air.",
    "Honey bees produce wax from glands on their abdomen.",
    "Glaciers move under their own weight.",
    "An estuary is where a river meets the sea and fresh water mixes with salt.",
    "Mosses have no true roots.",
    "Basalt is the most common rock of the ocean floor.",
    "A canal lock raises or lowers boats between two levels of water.",
    "Clouds are made of tiny droplets or crystals of ice.",
    "Iron expands when it is heated, which is why bridges have joints."
] as const;

const LINKS = 8;
const SENTENCES = 12;

/** A small deterministic sequence from an address (FNV-1a, then xorshift). */
function sequence(seed: string): () => number {
    let state = 0x811c9dc5;
    for (let index = 0; index < seed.length; index += 1) {
        state = Math.imul(state ^ seed.charCodeAt(index), 0x01000193);
    }
    state = state >>> 0 || 1;
    return () => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        state >>>= 0;
        return state;
    };
}

/** The page at one address. Nothing of the address itself is written into it. */
export function mazePage(path: string): string {
    const next = sequence(path);
    const pick = <T>(from: readonly T[]): T => from[next() % from.length]!;
    const title = `Notes on ${pick(TOPICS)} and ${pick(TOPICS)}`;
    const words = Array.from({ length: SENTENCES }, () => pick(FACTS));
    const links = Array.from({ length: LINKS }, () => {
        const [one, other] = [pick(TOPICS), pick(TOPICS)];
        return `<li><a rel="nofollow" href="/${one}-${other}-${next().toString(36)}">More on ${one} and ${other}</a></li>`;
    });
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow"><title>${title}</title></head><body><h1>${title}</h1><p>${words.join(" ")}</p><ul>${links.join("")}</ul></body></html>`;
}

export function sendMaze(res: ServerResponse, path: string): void {
    res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-robots-tag": "noindex, nofollow",
        [GUARD_ANSWER_HEADER]: "blocked"
    });
    res.end(mazePage(path));
}
