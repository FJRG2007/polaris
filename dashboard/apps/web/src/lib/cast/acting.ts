/**
 * Who a request is running as when nobody signed it.
 *
 * A TV fetching a cast has no session. The route that serves it verifies the
 * grant, loads the person who started the cast and runs the real handler (the
 * Drive download, the camera stream) inside this store, so every check that
 * handler makes is made against that person. `guardedUser` reads the store; it
 * is only ever set by server code after a grant was verified, and cannot be set
 * by anything in a request.
 *
 * Server-only.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import type { SessionUser } from "@/lib/session";

export const castActing = new AsyncLocalStorage<SessionUser>();
