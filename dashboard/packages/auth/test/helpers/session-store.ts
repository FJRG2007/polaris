/**
 * A session store over a map, the shape `readSession` asks of the database.
 */

import type { SessionStore } from "../../src/core/session.js";

export interface FakeSession {
    token: string;
    expiresAt: Date;
    updatedAt: Date;
    userId: string;
}

export interface FakeUser {
    id: string;
}

export function fakeSessionStore(rows: FakeSession[] = []) {
    const sessions = new Map(rows.map((row) => [row.token, row]));
    const store: SessionStore<FakeSession, FakeUser> = {
        find: async (token) => {
            const session = sessions.get(token);
            return session ? { session: { ...session }, user: { id: session.userId } } : null;
        },
        renew: async (token, change) => {
            const session = sessions.get(token);
            if (!session) return null;
            Object.assign(session, change);
            return { ...session };
        },
        remove: async (token) => {
            sessions.delete(token);
        }
    };
    return { store, sessions };
}
