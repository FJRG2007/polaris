/**
 * What the iPhone parts of the Downloads page share: whether this screen is one,
 * and where each installer's own guide lives.
 */

/** An iPad asks for desktop pages and calls itself a Mac, one with a touch screen. */
export function isApplePhone(agent: string, touchPoints: number): boolean {
    return /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && touchPoints > 1);
}

/** SideStore's and AltStore's own install guides. */
export const INSTALL_GUIDES = {
    SideStore: "https://docs.sidestore.io/docs/installation/prerequisites",
    AltStore: "https://altstore.io"
} as const;
