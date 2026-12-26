// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import type { Slide } from "@/lib/office/deck";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => (key: string) => key }));
// Only where the show is matters here, not what a slide looks like.
vi.mock("@/app/(app)/office/p/[id]/show-stage", () => ({
    STILL: {},
    ShowStage: () => null,
    useShowPlan: () => () => []
}));

const { Present } = await import("@/app/(app)/office/p/[id]/present");

afterEach(cleanup);

it("ends the show on a click on its end screen", () => {
    const onClose = vi.fn();
    render(
        <Present slides={[{ id: "one" } as Slide]} bySlide={new Map()} from={0} onClose={onClose} />
    );
    const show = screen.getByRole("dialog");
    fireEvent.click(show);
    expect(screen.getByText("slides.endOfShow")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(show);
    expect(onClose).toHaveBeenCalledOnce();
});
