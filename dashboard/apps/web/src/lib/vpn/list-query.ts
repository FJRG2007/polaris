/**
 * What the VPN's tables are narrowed by: a search and one cut each, read the
 * same way on the screen and in the action that answers it. Every cut is a
 * condition the database answers from an index (see the VPN list indexes in
 * the schema), never a filter run over rows already read.
 */

import { z } from "zod";

/** The longest search anybody may type. */
export const SEARCH_MAX = 120;

export const DEVICE_FILTERS = ["all", "online", "offline"] as const;
export const NODE_FILTERS = ["all", "direct", "tor"] as const;
export const ACCESS_FILTERS = ["all", "suspended"] as const;

export type DeviceFilter = (typeof DEVICE_FILTERS)[number];
export type NodeFilter = (typeof NODE_FILTERS)[number];
export type AccessFilter = (typeof ACCESS_FILTERS)[number];

/** A device counts as online while its last handshake is this recent. */
export const ONLINE_MS = 3 * 60_000;

const search = z.string().trim().max(SEARCH_MAX);

export const deviceListSchema = z.object({
    query: search,
    filter: z.enum(DEVICE_FILTERS)
});
export const nodeListSchema = z.object({
    query: search,
    filter: z.enum(NODE_FILTERS)
});
export const accessListSchema = z.object({
    query: search,
    filter: z.enum(ACCESS_FILTERS)
});

export type DeviceListParams = z.infer<typeof deviceListSchema>;
export type NodeListParams = z.infer<typeof nodeListSchema>;
export type AccessListParams = z.infer<typeof accessListSchema>;

/** A cursor as it comes back from the browser: opaque, bounded, or none. */
export const cursorSchema = z.string().max(200).nullable();
