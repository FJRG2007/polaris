/**
 * @polaris/sdk - start, prompt and follow Polaris agent sessions from code.
 * `createPolarisClient` is the client; the schemas are the ones the routes
 * parse with, for a caller that wants to validate on its own side too.
 * `query` runs one prompt to the end of its turn as Claude Code's headless
 * messages (`HeadlessTurn` maps the frames for a caller that follows a
 * session itself).
 */

export { createPolarisClient, PolarisApiError, type EventsOptions, type PolarisClient, type PolarisClientOptions } from "./client.js";
export { query, type QueryOptions } from "./query.js";
export * from "./headless.js";
export { readSse, type SseMessage, type SseReader } from "./sse.js";
export * from "./schemas.js";
