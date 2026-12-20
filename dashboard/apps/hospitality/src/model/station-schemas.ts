/**
 * Inputs of a venue's stations and service steps. A new station's id is made by
 * the device, so a retried add makes one station, not two.
 */

import { z } from "zod";
import { PREP_MODES, STATION_KINDS, STATION_PREP_MODES } from "./stations";
import { STATION_FIRE_CHOICES } from "./fire-by-prep";

const id = z.string().uuid();

/** As many stations as a settings page lists. */
export const MAX_STATIONS = 30;

export const stationInput = z.object({
    venueId: id,
    id,
    name: z.string().trim().max(40),
    kind: z.enum(STATION_KINDS),
    /** The rooms it serves; empty serves every room. */
    roomIds: z.array(id).max(50).default([]),
    /** Empty follows the venue; missing (an older client) keeps what the station has. */
    prepMode: z.enum(STATION_PREP_MODES).optional(),
    /** Fire by prep time here: empty follows the venue; missing (an older client) keeps what the station has. */
    fireByPrep: z.enum(STATION_FIRE_CHOICES).optional()
});
export type StationInput = z.infer<typeof stationInput>;

export const removeStationInput = z.object({ venueId: id, id });
export type RemoveStationInput = z.infer<typeof removeStationInput>;

export const stationsRead = z.object({ venueId: id });

/** One step switched; the others stay as they are. */
export const stepInput = z.object({
    venueId: id,
    step: z.enum(["prep", "pass", "cleaning", "fire"]),
    on: z.boolean()
});
export type StepInput = z.infer<typeof stepInput>;

/** How the venue prepares orders (model/stations). */
export const prepModeInput = z.object({ venueId: id, mode: z.enum(PREP_MODES) });
export type PrepModeInput = z.infer<typeof prepModeInput>;
