import { bounded, choice, type RuleOptions } from "../rules/options";

export const WHEEL_SEATS = 16;
export const WHEEL_MODES = ["classic", "raffle", "elimination"] as const;
export type WheelMode = (typeof WHEEL_MODES)[number];
export const WHEEL_OPTIONS: RuleOptions = {
    mode: choice(...WHEEL_MODES),
    spinSeconds: bounded(3, 10, 5)
};
