// @vitest-environment jsdom

/**
 * An edit form opens on what is being edited, however long the page had been
 * open: the wipe that runs behind a closed dialog used to take the first
 * opening's values with it.
 */

import { act, useState } from "react";
import { DIALOG_WIPE_MS, useResetOnOpen } from "@polaris/ui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

function Form({ item, turn }: { item: string | null; turn: number }) {
    const [name, setName] = useState("");
    useResetOnOpen(item !== null, () => setName(item ?? ""));
    return <p>{`${name}|${turn}`}</p>;
}

function Page() {
    const [item, setItem] = useState<string | null>(null);
    const [turn, setTurn] = useState(0);
    return (
        <>
            <button onClick={() => setItem("Kept")}>open</button>
            <button onClick={() => setItem(null)}>close</button>
            <button onClick={() => setTurn((count) => count + 1)}>render</button>
            <Form item={item} turn={turn} />
        </>
    );
}

const wait = () => act(() => vi.advanceTimersByTime(DIALOG_WIPE_MS * 2));
const click = (name: string) => fireEvent.click(screen.getByText(name));

it.each([["at once", false], ["after the page has been open a while", true]])(
    "opens on the record %s, and wipes it once closed",
    (_when, late) => {
        render(<Page />);
        if (late) wait();
        click("open");
        expect(screen.queryByText("Kept|0")).toBeTruthy();
        click("render");
        expect(screen.queryByText("Kept|1")).toBeTruthy();
        click("close");
        wait();
        expect(screen.queryByText("|1")).toBeTruthy();
    }
);
