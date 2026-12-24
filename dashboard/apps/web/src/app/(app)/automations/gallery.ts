/**
 * The template gallery's one list: Polaris's built-in templates, the ones
 * installed apps declare and the ones an app builds on its own screens, each as
 * a card, searchable by what it says and by the app it belongs to. Pure, so the
 * tests walk it.
 */

/** One card of the gallery. */
export interface GalleryCard {
    readonly key: string;
    /** The app it belongs to, for its icon and its name in the search; null for Polaris's own. */
    readonly app: string | null;
    readonly name: string;
    readonly description: string;
    /** Set on a template an app builds itself: where picking it goes. */
    readonly href?: string;
}

/** The cards in gallery order: built-in, then installed apps' own, then the ones an app opens. */
export function galleryCards(input: {
    readonly builtIn: readonly GalleryCard[];
    readonly appTemplates: readonly GalleryCard[];
    readonly linked: readonly GalleryCard[];
}): GalleryCard[] {
    const seen = new Set<string>();
    return [...input.builtIn, ...input.appTemplates, ...input.linked].filter((card) => {
        if (seen.has(card.key)) return false;
        seen.add(card.key);
        return true;
    });
}

const fold = (text: string) =>
    text
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .toLowerCase();

/** The cards every word of `term` is found in (name, description or app name), accents and case ignored. */
export function filterGallery(
    cards: readonly GalleryCard[],
    term: string,
    appName: (app: string) => string | undefined
): GalleryCard[] {
    const words = fold(term.trim()).split(/\s+/).filter(Boolean);
    if (words.length === 0) return [...cards];
    return cards.filter((card) => {
        const hay = fold(
            [card.name, card.description, card.app ? appName(card.app) : ""].join(" ")
        );
        return words.every((word) => hay.includes(word));
    });
}
