// @vitest-environment jsdom

/**
 * A promise a server page hands to the iPhone card arrives as React's own
 * thenable, whose `then` returns nothing. Picking iPhone used to chain
 * `.catch` on that nothing and take Account > Downloads down.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MessagesWrapper } from "../setup/i18n";
import { LiveIosFiles } from "@/components/app-download-offers";
import type { AppLookup } from "@/lib/app-releases";

afterEach(cleanup);

/** What a server-sent promise looks like on the client: `then` with no answer. */
function flightThenable<T>(value: T): Promise<T> {
    return {
        then(resolve?: (value: T) => unknown) {
            resolve?.(value);
            return undefined;
        }
    } as unknown as Promise<T>;
}

describe("the iPhone card", () => {
    it("draws with a source address handed down from the server", async () => {
        const lookup: Promise<AppLookup> = new Promise(() => undefined);
        render(
            <LiveIosFiles
                repo="example/iphone"
                lookup={lookup}
                sourceUrl={flightThenable("https://polaris.example/api/polaris/ios-source")}
            />,
            { wrapper: MessagesWrapper }
        );
        expect(await screen.findAllByRole("button")).not.toHaveLength(0);
    });
});
