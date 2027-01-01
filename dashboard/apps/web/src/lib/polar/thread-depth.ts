/**
 * How far back a Code session's thread reads: a page of messages at a time,
 * the newest first, up to a ceiling. Client-safe.
 */

export const THREAD_PAGE = 100;
export const THREAD_PAGES_MAX = 10;
