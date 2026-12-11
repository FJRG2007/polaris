/**
 * What a phone app's performance report may contain, checked before it is
 * written anywhere (`api/mobile/perf-report`). Bounded on every axis: the
 * phone's ring holds `RING_SIZE` records and `MAX_STREAMS` streams, and a body
 * that claims more is not one the app sent.
 */
import { z } from "zod";
import * as phonePerf from "@/lib/phone-perf";

/** An hour is past any one measurement worth keeping. */
const millis = z.number().finite().nonnegative().max(3_600_000);
const label = z.string().trim().max(500);
const path = z.string().trim().max(500);

const record = z
    .object({
        kind: z.enum(["task", "frame", "input", "gesture", "fetch"]),
        at: z.number().finite().nonnegative().max(1e10),
        duration: millis,
        label,
        path,
        dropped: z.number().int().nonnegative().max(1_000_000).optional(),
        protocol: z.string().trim().max(20).optional()
    })
    .strict();

export const phonePerfReportSchema = z
    .object({
        path,
        protocol: z.string().trim().max(20),
        uptimeMs: z.number().finite().nonnegative().max(1e10),
        screen: z
            .object({
                width: z.number().finite().nonnegative().max(100_000),
                height: z.number().finite().nonnegative().max(100_000),
                ratio: z.number().finite().positive().max(20)
            })
            .strict(),
        memoryMb: z.number().finite().nonnegative().max(10_000_000).nullable(),
        cores: z.number().int().nonnegative().max(1024).nullable(),
        records: z.array(record).max(phonePerf.RING_SIZE),
        streams: z
            .array(z.object({ path, openedAt: z.number().finite().nonnegative().max(1e10) }).strict())
            .max(phonePerf.MAX_STREAMS)
    })
    .strict();
