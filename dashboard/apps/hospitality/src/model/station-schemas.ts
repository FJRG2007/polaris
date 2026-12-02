/**
 * Inputs of a venue's stations and service steps. A new station's id is made by
 * the device, so a retried add makes one station, not two.
 */

import { z } from "zod";
import { STATION_KINDS } from "./stations";

const id = z.string().uuid();

/** As many stations as a settings page lists. */
export const MAX_STATIONS = 30;

export const stationInput = z.object({
    venueId: id,
    id,
    name: z.string().trim().max(40),
    kind: z.enum(STATION_KINDS),
    /** The rooms it serves; empty serves every room. */
    roomIds: z.array(id).max(50).default([])
});
export type StationInput = z.infer<typeof stationInput>;

export const removeStationInput = z.object({ venueId: id, id });
export type RemoveStationInput = z.infer<typeof removeStationInput>;

export const stationsRead = z.object({ venueId: id });

/** One step switched; the others stay as they are. */
export const stepInput = z.object({ venueId: id, step: z.enum(["prep", "pass", "cleaning"]), on: z.boolean() });
export type StepInput = z.infer<typeof stepInput>;
