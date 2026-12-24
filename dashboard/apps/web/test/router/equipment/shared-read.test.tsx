// @vitest-environment jsdom

/** Screens that mount together share one read, and a reload starts its own. */

import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";

describe("useVpnRead", () => {
    it("asks once for two readers of one key, and again on reload", async () => {
        const load = vi.fn(async () => ({ value: 1 }));
        const both = renderHook(() => [
            useVpnRead("router:equipment:wan:x", load, "failed"),
            useVpnRead("router:equipment:wan:x", load, "failed")
        ]);
        await act(async () => undefined);
        expect(load).toHaveBeenCalledTimes(1);
        expect(both.result.current[1]!.data).toEqual({ value: 1 });
        await act(async () => both.result.current[0]!.reload());
        expect(load).toHaveBeenCalledTimes(2);
    });
});
