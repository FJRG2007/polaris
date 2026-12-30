"use client";

import { BoardScreen } from "@/components/polar/reviews/board-screen";
import type { BoardView } from "@/lib/review-boards/store";

export function ReviewGuest({ token, initial }: { token: string; initial: BoardView }) {
    return <BoardScreen key={initial.id} initial={initial} guest={token} />;
}
