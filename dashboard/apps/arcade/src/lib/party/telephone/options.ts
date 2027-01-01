import { bounded, type RuleOptions } from "../rules/options";

export const TELEPHONE_MIN = 3;
export const TELEPHONE_SEATS = 16;
export const TELEPHONE_OPTIONS: RuleOptions = {
    writeSeconds: bounded(20, 180, 60),
    drawSeconds: bounded(30, 240, 90),
    describeSeconds: bounded(20, 180, 60)
};
