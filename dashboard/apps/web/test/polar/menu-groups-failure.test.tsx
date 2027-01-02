// @vitest-environment jsdom
/** A "/" or "@" group the server cannot read is asked once, until retried. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useMenuGroups } from "@/components/polar/menu/use-menu-groups";

const groups = ["skills"] as const;
const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("a menu group that fails", () => {
    it("is not asked again until retried", async () => {
        const fetched = vi.fn(async () => Response.json({}, { status: 500 }));
        vi.stubGlobal("fetch", fetched);
        const { result } = renderHook(() => useMenuGroups(groups, "", {}, null));
        await wait(900);
        expect(fetched).toHaveBeenCalledTimes(1);
        expect(result.current.stateOf("skills").failed).toBe(true);
        act(() => result.current.retry());
        await wait(400);
        expect(fetched).toHaveBeenCalledTimes(2);
    });
});
