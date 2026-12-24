/**
 * The page that says how to have Polaris somewhere other than this tab.
 *
 * Two things were wrong with it, and both were about what it says when there is
 * nothing to download yet.
 *
 * **It read as an instruction to go and compile something.** "It is built from
 * this repository and released on a tag of its own" is true and is no use to the
 * person reading it: this is a product whose whole premise is that nobody opens
 * a terminal. What somebody needs to know is that no version is out and that the
 * files will be here when one is.
 *
 * **And the instructions for loading it were one paragraph with four steps in
 * it, twice.** Somebody following those is in another window, holding their
 * place in a sentence. They are steps, so they are drawn as steps.
 *
 * The disabled store button went with them: a button that cannot be pressed
 * implies a file that is nearly ready, which is a different and untrue claim.
 */

import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
const page = // The page and the shared layout it renders, which the public site draws too.
    Promise.all([
        readFile(`${SRC}app/(app)/account/downloads/page.tsx`, "utf8"),
        readFile(`${SRC}../../../packages/ui/src/downloads/account/downloads-page.tsx`, "utf8")
    ]).then((parts) => parts.join(" "));
const extensionCard = readFile(
    `${SRC}../../../packages/ui/src/downloads/account/extension-card.tsx`,
    "utf8"
);
// The offer is drawn by `app-download-offers` and awaited by `app-download`, and
// its sentences live in the English catalog, so all three are what it says.
const files = Promise.all([
    readFile(`${SRC}components/app-download.tsx`, "utf8"),
    readFile(`${SRC}../../../packages/ui/src/downloads/account/app-download-offers.tsx`, "utf8"),
    readFile(`${SRC}../messages/en-US/components.json`, "utf8")
]).then((parts) => parts.join(" "));

/**
 * The file with its line wrapping taken out.
 *
 * A sentence written in JSX is broken across lines by the formatter, so asking
 * the raw file whether it still contains one passes for the wrong reason - the
 * words are all there, only not adjacent. That is exactly how the sentence below
 * survived a test written to see it gone, so every assertion about prose here
 * goes through this.
 */
const flat = (source: string) => source.replace(/\s+/g, " ");

describe("when nothing has been published", () => {
    it("says so, and says where it will appear", async () => {
        const source = flat(await files);
        expect(source).toContain(
            "No version has been published yet. The files appear here, one per browser, as soon as one is."
        );
        expect(source).toContain(
            "Not available yet. To use Polaris in its own window today, install it as an app below."
        );
    });

    it("no longer sends the reader to the repository to build it", async () => {
        // Said in two places, and only one of them was the download center: the
        // offer drawn on the preferences and clients screens carried the same
        // instruction to go and build it from a checkout.
        expect(flat(await files)).not.toContain("It is built from this repository");
    });

    it("offers no button that cannot be pressed", async () => {
        // A disabled Download implies a file that is nearly ready. There is no
        // file, and the sentence above says exactly that instead.
        const source = flat(await page);
        expect(source).not.toContain("Get it from the store");
        expect(source).not.toContain("<Button");
    });
});

describe("waiting on GitHub", () => {
    it("holds nothing back: every card is drawn whole, and only versions and links fill in", async () => {
        // The cards, their rows, their buttons and the steps are all in the first
        // paint. A Suspense boundary here put the whole body of a card - its
        // Android and iOS rows, every description - behind a skeleton until GitHub
        // and the stores answered (BUG-0260).
        const source = flat(await page);
        for (const lookup of [
            "<ExtensionFiles repo={repo} />",
            "<DesktopFiles repo={repo} />",
            "<AndroidFiles repo={repo} />",
            "<TerminalFiles repo={repo} />",
            "<StreamDeckRelease repo={repo} />",
            "<CompanionRelease repo={repo} />"
        ]) {
            expect(source).toContain(lookup);
        }
        // Only the Stream Deck list - which reads what keys are on this
        // account, not GitHub or a store - waits behind a boundary of its own.
        // The command line's own boundary never hides real content: its
        // fallback is the same card, drawn with the page's own address.
        expect(source.match(/<Suspense/g)).toHaveLength(2);
        expect(source).toContain(
            '<Suspense fallback={<Skeleton className="h-64 w-full" aria-busy="true" />}> <Decks'
        );
        expect(source).toContain("<Suspense fallback={terminal(null)}>");
    });
});

describe("loading it by hand", () => {
    it("is a guided sequence, not a paragraph with the steps inside it", async () => {
        // Under the browser picked on the card, which starts on the reader's own.
        const source = await extensionCard;
        expect(source).toContain(
            "<ExtensionSteps key={browser} initial={browser} picker={false} />"
        );
        expect(source).toContain("<ExtensionCommand repo={repo} browser={browser} />");
        expect(await page).toContain("<ExtensionCard");
    });

    it("no longer writes one browser's steps into the page itself", async () => {
        // They moved into `browser-guide`, where which file and which address
        // each browser takes can be asserted. `extension-steps` covers the rest.
        const source = await page;
        expect(source).not.toContain("function LoadSteps(");
        expect(source).not.toContain('browser="Chrome, Edge, Brave, Opera"');
    });
});

describe("when there is a version", () => {
    it("names it, and links what changed in it", async () => {
        const source = await files;
        expect(source).toContain('<Badge variant="neutral">{download.version}</Badge>');
        expect(source).toContain("What changed");
    });
});
