import type { ShowCommand, ShowReport } from "@/lib/tv/show/shows";

/** What the thing on screen offers the loop: its state, and what it can be told. */
export interface Player {
    report: () => ShowReport;
    /** False while it cannot act on it yet: the command is then asked again. */
    run: (command: ShowCommand) => boolean;
}
