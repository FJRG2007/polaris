/**
 * A presentation made in Polaris, read on the server as one person: what the
 * TV draws and what the presenter view reads, as plain data.
 *
 * Read as the person who sent it, on every read, so an access taken back stops
 * the deck too.
 *
 * Server-only.
 */

import * as Y from "yjs";
import * as deck from "@/lib/office/deck";
import { sessionCan } from "@/lib/session";
import type { OfficeShowDeck } from "./deck-types";
import { actingUser } from "@/lib/mcp/acting-user";
import { OFFICE_FIELDS } from "@/lib/office/content";
import { readDocument } from "@/lib/office/documents";

export interface OfficeDeck {
    readonly title: string;
    readonly deck: OfficeShowDeck;
}

/** Null for one this person cannot open, or that is not a presentation. */
export async function readOfficeDeck(userId: string, documentId: string): Promise<OfficeDeck | null> {
    const user = await actingUser(userId);
    if (!user || !(await sessionCan(user, "office.use"))) return null;
    const found = await readDocument({ id: userId }, documentId);
    if (!found || found.view.kind !== "slides") return null;

    const doc = new Y.Doc();
    if (found.content) Y.applyUpdate(doc, found.content);
    const fields = OFFICE_FIELDS.slides;
    const slides = doc.getArray<deck.Slide>(fields.slides).toArray();
    const images = doc.getMap<string>(fields.images);
    const notes = new Map(doc.getMap<string>(fields.notes).entries());
    const bySlide = deck.groupBySlide(new Map(doc.getMap(fields.boxes).entries()));
    const transitions = doc.getMap(fields.transitions);
    const animations = doc.getMap(fields.animations);
    // A picture kept once in the deck is put back where each box names it.
    const source = (src: string): string =>
        src.startsWith(deck.IMAGE_PREFIX)
            ? (images.get(src.slice(deck.IMAGE_PREFIX.length)) ?? "")
            : src;

    return {
        title: found.view.title,
        deck: {
            type: "office",
            // The notes blanked: a deck from before they had their own map keeps
            // them on the slide, and the TV is never handed them.
            slides: slides.map((slide) => ({ id: slide.id, notes: "" })),
            boxes: slides.map((slide) => [
                slide.id,
                (bySlide.get(slide.id) ?? []).map((box) =>
                    box.src ? { ...box, src: source(box.src) } : box
                )
            ]),
            transitions: slides.map((slide) => [slide.id, transitions.get(slide.id) ?? null]),
            animations: slides.map((slide) => [slide.id, animations.get(slide.id) ?? null]),
            theme: [...doc.getMap<string>(fields.theme).entries()],
            backgrounds: [...doc.getMap<string>(fields.backgrounds).entries()],
            notes: slides.map((slide) => deck.notesOf(slide, notes))
        }
    };
}
