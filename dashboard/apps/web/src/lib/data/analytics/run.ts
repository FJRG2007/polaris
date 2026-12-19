/**
 * How the analytics statements are sent: one at a time, read-only, under a short
 * timeout that dies with the statement.
 */

import type { DataDriver, QueryResult } from "../driver";
import { ANALYTICS_TIMEOUT_MS, type Query } from "./postgres";

type Bounded = (statement: string, ms: number) => Promise<QueryResult[]>;

/**
 * A `Query` over an open driver. The Postgres driver answers `queryWithin`, which
 * sets the timeout for the one statement and nothing after it; asked of the
 * driver rather than imported so no request loads `pg` for it.
 */
export function boundedQuery(driver: DataDriver): Query {
    const within = (driver as { queryWithin?: Bounded }).queryWithin;
    return (statement) =>
        typeof within === "function"
            ? within.call(driver, statement, ANALYTICS_TIMEOUT_MS)
            : driver.run(statement);
}
