/**
 * What each operating system gives the engine: something that looks, something
 * that presses, and the apps that can be opened.
 */

import type { Eye, Hands, StartApp } from "./engine";

export interface ComputerSystem {
    eye(): Eye;
    /** Null when this system will not take input. */
    hands(): Hands | null;
    startApps(): Promise<StartApp[]>;
    launch(app: StartApp): Promise<void>;
    close(): void;
}
