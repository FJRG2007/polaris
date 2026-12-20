// @vitest-environment jsdom

/**
 * Dropping files on a surface attaches them: the overlay shows while files are
 * held over it, the drop hands them over and never reaches an editor inside,
 * and drags that carry no files pass through.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
    FileDropOverlay,
    FileDropSinkProvider,
    useFileDrop,
    useFileDropArea,
    useFileDropSink
} from "@/components/file-drop";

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

function Box({ name, onFiles }: { name: string; onFiles: (files: File[]) => void }) {
    const inArea = useFileDropSink(onFiles, true);
    const { over, dropProps } = useFileDrop({ onFiles, disabled: inArea });
    return (
        <div data-testid={name} {...dropProps}>
            {over ? <span role="note">{name} overlay</span> : null}
        </div>
    );
}

function Conversation({ boxes }: { boxes: { name: string; onFiles: (files: File[]) => void }[] }) {
    const area = useFileDropArea();
    return (
        <FileDropSinkProvider value={area.register}>
            <div data-testid="conversation" {...area.dropProps} className="relative">
                <ul data-testid="messages" />
                {boxes.map((box) => (
                    <Box key={box.name} name={box.name} onFiles={box.onFiles} />
                ))}
                <FileDropOverlay over={area.over} label="Drop to attach" />
            </div>
        </FileDropSinkProvider>
    );
}

describe("dropping files anywhere over a conversation", () => {
    it("attaches a file dropped on the messages to the composer, with one overlay", () => {
        const onFiles = vi.fn();
        render(<Conversation boxes={[{ name: "main", onFiles }]} />);
        const file = new File(["fixture"], "clip.mp4", { type: "video/mp4" });
        fireEvent.dragEnter(screen.getByTestId("messages"), withFiles([file]));
        expect(screen.getByRole("status").textContent).toBe("Drop to attach");
        fireEvent.dragEnter(screen.getByTestId("main"), withFiles([file]));
        expect(screen.queryByRole("note")).toBeNull();
        fireEvent.drop(screen.getByTestId("messages"), withFiles([file]));
        expect(onFiles).toHaveBeenCalledWith([file]);
    });

    it("hands the drop to the box opened last, and back when it closes", () => {
        const main = vi.fn();
        const reply = vi.fn();
        const file = new File(["fixture"], "fixture.pdf", { type: "application/pdf" });
        const { rerender } = render(
            <Conversation
                boxes={[
                    { name: "main", onFiles: main },
                    { name: "reply", onFiles: reply }
                ]}
            />
        );
        fireEvent.drop(screen.getByTestId("messages"), withFiles([file]));
        expect(reply).toHaveBeenCalledTimes(1);
        rerender(<Conversation boxes={[{ name: "main", onFiles: main }]} />);
        fireEvent.drop(screen.getByTestId("messages"), withFiles([file]));
        expect(main).toHaveBeenCalledTimes(1);
    });

    it("takes nothing when no composer in it accepts files", () => {
        render(<Conversation boxes={[]} />);
        const file = new File(["fixture"], "fixture.pdf", { type: "application/pdf" });
        fireEvent.dragEnter(screen.getByTestId("messages"), withFiles([file]));
        expect(screen.queryByRole("status")).toBeNull();
    });
});
