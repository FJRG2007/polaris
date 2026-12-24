/**
 * `core.isGenericGameName` as a SQL condition on a row's "name" column, for the
 * statements that read or tidy stored games in the database: the same list and
 * versioned-runtime pattern, the same trimming, lowercasing and `.exe` removal.
 */

import { Prisma } from "@polaris/db";
import * as core from "@polaris/core";

/** True for a row whose "name" is a folder or a runtime ("bin", "java", "jdk-21"), or empty. */
export function genericGameNameSql(): Prisma.Sql {
    return Prisma.sql`(btrim(regexp_replace(lower(btrim("name")), '[.]exe$', '')) = ANY(${[...core.GENERIC_GAME_NAMES]}::text[])
        OR btrim(regexp_replace(lower(btrim("name")), '[.]exe$', '')) ~ ${core.VERSIONED_RUNTIME_PATTERN}::text
        OR btrim("name") = '')`;
}
