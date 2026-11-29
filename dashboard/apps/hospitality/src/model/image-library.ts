/**
 * The product photos the app ships: typical Spanish bar products, one square
 * 512 px WebP each, shipped in the app's own bundle (`assets/library`,
 * `polaris.assets` in package.json) and served by Polaris itself, so they
 * load on a venue's network with no internet. Who took each one and on what
 * licence is in `manifest.json` beside the files.
 *
 * The picker filters this list in the browser - no request - so the photos
 * answer the first letter typed. Keywords carry the other language and the
 * words people actually type ("birra", "tapa"), the visible name comes from the
 * message files.
 */

export const LIBRARY_BASE = "/api/app-bundles/hospitality/current/assets/library/";

export type LibraryCategory = "drinks" | "coffee" | "breakfast" | "tapas" | "mains" | "desserts";

export interface LibraryImage {
    readonly id: string;
    readonly category: LibraryCategory;
    readonly keywords: readonly string[];
}

export const LIBRARY_CATEGORIES: readonly LibraryCategory[] = ["drinks", "coffee", "breakfast", "tapas", "mains", "desserts"];

export const LIBRARY: readonly LibraryImage[] = [
    { id: "cana", category: "drinks", keywords: ["beer", "cerveza", "caña", "birra", "draft", "tercio", "jarra"] },
    { id: "tinto-de-verano", category: "drinks", keywords: ["tinto de verano", "summer wine", "sangria", "wine"] },
    { id: "red-wine", category: "drinks", keywords: ["red wine", "vino tinto", "vino", "copa", "wine"] },
    { id: "vermouth", category: "drinks", keywords: ["vermouth", "vermut", "vermú", "aperitivo"] },
    { id: "water", category: "drinks", keywords: ["water", "agua", "vaso"] },
    { id: "cola", category: "drinks", keywords: ["cola", "soda", "refresco", "soft drink", "coke"] },
    { id: "orange-juice", category: "drinks", keywords: ["orange juice", "zumo de naranja", "zumo", "juice"] },
    { id: "cafe-con-leche", category: "coffee", keywords: ["coffee", "café con leche", "latte", "café"] },
    { id: "espresso", category: "coffee", keywords: ["espresso", "café solo", "solo", "coffee", "café"] },
    { id: "cortado", category: "coffee", keywords: ["cortado", "macchiato", "coffee", "café"] },
    { id: "pan-con-tomate", category: "breakfast", keywords: ["toast", "tostada", "pan con tomate", "pan tumaca", "tomato"] },
    { id: "croissant", category: "breakfast", keywords: ["croissant", "cruasán", "bollería", "pastry"] },
    { id: "churros", category: "breakfast", keywords: ["churros", "chocolate", "porras"] },
    { id: "tortilla", category: "tapas", keywords: ["tortilla", "spanish omelette", "tortilla de patatas", "pincho", "omelette"] },
    { id: "croquetas", category: "tapas", keywords: ["croquetas", "croquettes", "croqueta"] },
    { id: "patatas-bravas", category: "tapas", keywords: ["bravas", "patatas bravas", "potatoes", "fries"] },
    { id: "jamon", category: "tapas", keywords: ["jamón", "ham", "ibérico", "serrano", "embutido"] },
    { id: "calamares", category: "tapas", keywords: ["calamares", "squid", "calamari", "rabas"] },
    { id: "pulpo", category: "tapas", keywords: ["pulpo", "octopus", "pulpo a la gallega", "pulpo a feira"] },
    { id: "gambas-al-ajillo", category: "tapas", keywords: ["gambas", "prawns", "shrimp", "ajillo", "garlic"] },
    { id: "pimientos-de-padron", category: "tapas", keywords: ["pimientos", "padrón", "peppers"] },
    { id: "aceitunas", category: "tapas", keywords: ["olives", "aceitunas", "olivas"] },
    { id: "ensaladilla-rusa", category: "tapas", keywords: ["ensaladilla", "russian salad", "potato salad"] },
    { id: "manchego", category: "tapas", keywords: ["cheese", "queso", "manchego"] },
    { id: "bocadillo", category: "mains", keywords: ["sandwich", "bocadillo", "bocata", "baguette"] },
    { id: "paella", category: "mains", keywords: ["paella", "rice", "arroz"] },
    { id: "gazpacho", category: "mains", keywords: ["gazpacho", "salmorejo", "soup", "sopa"] },
    { id: "flan", category: "desserts", keywords: ["flan", "custard", "dessert", "postre", "pudding"] }
];

export function libraryAddress(image: Pick<LibraryImage, "id">): string {
    return `${LIBRARY_BASE}${image.id}.webp`;
}

/** Lower case, no accents, single spaces: "Café  con Leche" finds "cafe con leche". */
export function foldSearch(value: string): string {
    return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/\s+/g, " ");
}

/**
 * The library photos a search matches, in library order. Every word typed has
 * to appear in the item's name (as the reader sees it), its keywords or its
 * category name; nothing typed is everything.
 */
export function searchLibrary(
    query: string,
    nameOf: (image: LibraryImage) => string,
    categoryOf: (category: LibraryCategory) => string,
    items: readonly LibraryImage[] = LIBRARY
): LibraryImage[] {
    const words = foldSearch(query).split(" ").filter(Boolean);
    if (words.length === 0) return [...items];
    return items.filter((image) => {
        const text = foldSearch([nameOf(image), categoryOf(image.category), image.id, ...image.keywords].join(" "));
        return words.every((word) => text.includes(word));
    });
}
