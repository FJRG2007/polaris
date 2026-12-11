// @vitest-environment jsdom

/**
 * Dropping files on a surface attaches them: the overlay shows while files are
 * held over it, the drop hands them over and never reaches an editor inside,
 * and drags that carry no files pass through.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FileDropOverlay, useFileDrop } from "@/components/file-drop";

afterEach(cleanup);

function Surface({
    onFiles,
    onInnerDrop
}: {
    onFiles: (files: File[]) => void;
    onInnerDrop: () => void;
}) {
    const { over, dropProps } = useFileDrop({ onFiles });
    return (
        <div data-testid="surface" {...dropProps} className="relative">
            <FileDropOverlay over={over} label="Drop files to attach" />
            <textarea data-testid="body" onDrop={onInnerDrop} />
        </div>
    );
}

const withFiles = (files: File[]) => ({
    dataTransfer: { types: ["Files"], files, dropEffect: "none" }
});

describe("dropping files on a composer", () => {
    it("shows the overlay while files are over it and attaches what is dropped on the body", () => {
        const onFiles = vi.fn();
        const onInnerDrop = vi.fn();
        render(<Surface onFiles={onFiles} onInnerDrop={onInnerDrop} />);
        const file = new File(["fixture"], "fixture.pdf", { type: "application/pdf" });
        fireEvent.dragEnter(screen.getByTestId("body"), withFiles([file]));
        expect(screen.getByRole("status").textContent).toBe("Drop files to attach");
        fireEvent.drop(screen.getByTestId("body"), withFiles([file]));
        expect(onFiles).toHaveBeenCalledWith([file]);
        expect(onInnerDrop).not.toHaveBeenCalled();
        expect(screen.queryByRole("status")).toBeNull();
    });

    it("leaves a drag of text alone", () => {
        const onFiles = vi.fn();
        const onInnerDrop = vi.fn();
        render(<Surface onFiles={onFiles} onInnerDrop={onInnerDrop} />);
        const text = { dataTransfer: { types: ["text/plain"], files: [] } };
        fireEvent.dragEnter(screen.getByTestId("body"), text);
        expect(screen.queryByRole("status")).toBeNull();
        fireEvent.drop(screen.getByTestId("body"), text);
        expect(onFiles).not.toHaveBeenCalled();
        expect(onInnerDrop).toHaveBeenCalled();
    });

    it("hides the overlay only once the drag has left the whole surface", () => {
        render(<Surface onFiles={vi.fn()} onInnerDrop={vi.fn()} />);
        const drag = withFiles([]);
        fireEvent.dragEnter(screen.getByTestId("surface"), drag);
        fireEvent.dragEnter(screen.getByTestId("body"), drag);
        fireEvent.dragLeave(screen.getByTestId("surface"), drag);
        expect(screen.getByRole("status")).toBeTruthy();
        fireEvent.dragLeave(screen.getByTestId("body"), drag);
        expect(screen.queryByRole("status")).toBeNull();
    });
});
