"use client";

/**
 * The way of installing picked for iPhone on the phones card, for what is drawn
 * inside it: the release arrives as a slot from the server, so it cannot be
 * handed the choice as a prop (`browser-choice.ts` does the same for browsers).
 */

import { createContext } from "react";

export type IosWay = "web" | "paid" | "sidestore" | "altstore";

export const IosChoice = createContext<IosWay>("sidestore");
