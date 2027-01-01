import { bounded, choice, type RuleOptions } from "../rules/options";

export const HILO_SEATS = 8;
export const HILO_OPTIONS: RuleOptions = {
    deck: choice("cards", "numbers"),
    rounds: bounded(3, 20, 10),
    players: bounded(1, 8, 2),
    turnSeconds: bounded(0, 60, 0)
};
