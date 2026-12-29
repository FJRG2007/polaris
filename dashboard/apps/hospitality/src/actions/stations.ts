"use server";

/**
 * A venue's preparation stations and service steps, for managers
 * (`hospitality.manage`). Every input is validated first.
 */

import * as stations from "../lib/stations";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import type { ServiceSteps } from "../model/stations";
import { prepModeInput, removeStationInput, stationInput, stationsRead, stepInput } from "../model/station-schemas";

export async function readStationsAction(raw: unknown): Promise<Outcome<stations.StationsView>> {
    const input = stationsRead.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.read", scoped(input.data, (user) => stations.readStations(input.data.venueId, user)));
}

export async function saveStationAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = stationInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async (user) => ({ id: await stations.saveStation(input.data, user) }), { stationId: input.data.id }));
}

export async function removeStationAction(raw: unknown): Promise<Outcome<object>> {
    const input = removeStationInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async (user) => (await stations.removeStation(input.data, user), {}), { stationId: input.data.id }));
}

export async function setStepAction(raw: unknown): Promise<Outcome<{ steps: ServiceSteps }>> {
    const input = stepInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async (user) => ({ steps: await stations.setStep(input.data, user) })));
}

export async function setPrepModeAction(raw: unknown): Promise<Outcome<{ steps: ServiceSteps }>> {
    const input = prepModeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async (user) => ({ steps: await stations.setPrepMode(input.data, user) })));
}
