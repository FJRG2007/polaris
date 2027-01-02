/**
 * A tool's zod schema for the AI SDK, typed by what it parses to. Inferring it
 * through `tool()` itself walks the whole schema type and, for a large one, runs
 * the compiler out of depth and memory. Pure.
 */

import type { z } from "zod";
import type { FlexibleSchema } from "ai";

export function toolSchema<T extends z.ZodType>(input: T): FlexibleSchema<z.infer<T>> {
    return input as unknown as FlexibleSchema<z.infer<T>>;
}
