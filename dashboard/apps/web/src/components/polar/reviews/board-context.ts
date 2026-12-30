"use client";

import { createContext, useContext } from "react";
import type { BoardView } from "@/lib/review-boards/store";
import type { DiffFile } from "@/lib/review-boards/diff-files";

export interface BoardContextValue {
    board: BoardView;
    /** Show a source anchor beside the board. */
    openSource: (anchor: string) => void;
    /** One stored file's two sides, fetched once per board version. */
    loadFile: (path: string) => Promise<{ base: string | null; head: string | null } | null>;
    loadDiff: (paths: string[]) => Promise<DiffFile[]>;
    /** The link's token when the reader has no account. */
    guest: string | null;
    /** The address of another board of the same stack. */
    boardHref: (id: string) => string;
    viewed: ReadonlySet<string>;
    setViewed: (key: string, viewed: boolean) => void;
}

export const BoardContext = createContext<BoardContextValue | null>(null);

export function useBoard(): BoardContextValue {
    const value = useContext(BoardContext);
    if (!value) throw new Error("A board block was drawn outside its board.");
    return value;
}
