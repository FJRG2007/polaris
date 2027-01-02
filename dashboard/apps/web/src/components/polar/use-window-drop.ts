"use client";

import { useEffect, useRef, type RefObject } from "react";

/**
 * Files dropped anywhere on the window go to the one composer on screen. A drop
 * something else took - the terminal, the file explorer, the composer itself -
 * is left alone, and with two composers side by side neither guesses.
 */
export function useWindowDrop(
    box: RefObject<HTMLElement | null>,
    take: ((files: File[]) => void) | null
): void {
    const taking = useRef(take);
    taking.current = take;
    useEffect(() => {
        const node = box.current;
        if (!node) return;
        node.setAttribute("data-window-drop", "");
        const alone = () =>
            [...document.querySelectorAll<HTMLElement>("[data-window-drop]")].filter(
                (one) => one.offsetParent !== null
            );
        const mine = (event: DragEvent) =>
            Boolean(taking.current) &&
            !event.defaultPrevented &&
            Boolean(event.dataTransfer?.types.includes("Files")) &&
            !document.querySelector("[role=dialog]") &&
            alone().length === 1 &&
            alone()[0] === node;
        const over = (event: DragEvent) => {
            if (mine(event)) event.preventDefault();
        };
        const drop = (event: DragEvent) => {
            if (!mine(event)) return;
            event.preventDefault();
            taking.current?.(Array.from(event.dataTransfer!.files));
        };
        window.addEventListener("dragover", over);
        window.addEventListener("drop", drop);
        return () => {
            node.removeAttribute("data-window-drop");
            window.removeEventListener("dragover", over);
            window.removeEventListener("drop", drop);
        };
    }, [box]);
}
