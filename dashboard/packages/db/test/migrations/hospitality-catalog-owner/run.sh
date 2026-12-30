#!/usr/bin/env bash
# Upgrades a real PostgreSQL database through the hospitality catalog owner
# migration, the way an install does (prisma migrate deploy), and checks it.
#
#   run.sh empty|multi|single|legacy
#
# Needs psql, the workspace installed, and PGHOST/PGUSER/PGPASSWORD for a
# server where it may drop and create the database "catalog_<scenario>".
set -euo pipefail

scenario=${1:?usage: run.sh empty|multi|single|legacy}
here=$(cd "$(dirname "$0")" && pwd)
db=$(cd "$here/../../.." && pwd)
migration=20290423000000_hospitality_catalog_owner
export PGDATABASE="catalog_$scenario"
export POLARIS_DATABASE_URL="postgresql://$PGUSER:$PGPASSWORD@$PGHOST:5432/$PGDATABASE"
psql -q -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $PGDATABASE" -c "CREATE DATABASE $PGDATABASE"
# Inside the package, so the Prisma CLI of the workspace is found; removed on exit.
work=$(mktemp -d "$db/.migration-test.XXXXXX")
trap 'rm -rf "$work"' EXIT
sql() { psql -q -X -v ON_ERROR_STOP=1 "$@"; }
deploy() { (cd "$db" && npx prisma migrate deploy --schema "$work/prisma/schema.prisma" > "$work/deploy.log" 2>&1) || { tail -40 "$work/deploy.log"; return 1; }; }

# A copy, so the checkout is never touched.
cp -r "$db/prisma" "$work/prisma"

if [ "$scenario" = empty ]; then
    deploy
    echo "empty: a fresh database takes every migration"
    exit 0
fi

# The install as it is today: everything before the migration under test.
for dir in "$work"/prisma/migrations/*/; do
    name=$(basename "$dir")
    if [[ ! "$name" < "$migration" ]]; then rm -rf "$dir"; fi
done
deploy
sql -1 -f "$here/seed.sql"
org=""
case "$scenario" in
    multi) ;;
    single) org=aaaaaaaa-0000-4000-8000-000000000000; sql -c "UPDATE \"HospitalityVenue\" SET \"orgId\" = '$org'" ;;
    legacy) sql -c "UPDATE \"HospitalityVenue\" SET \"orgId\" = NULL" ;;
    *) echo "unknown scenario $scenario"; exit 2 ;;
esac
sql -f "$here/snapshot.sql"

# The update arrives.
rm -rf "$work/prisma" && cp -r "$db/prisma" "$work/prisma"
deploy

check() {
    if [ "$scenario" = multi ]; then (cd "$here" && sql -f assert-multi.sql); else sql -v org="$org" -f "$here/assert-one-shelf.sql"; fi
}
check

# A second run (a restored or half-recorded update) changes nothing.
sql -t -A -f "$here/dump.sql" > "$work/first"
for name in "$migration" 20290423000100_hospitality_printer_owner; do
    sql -1 -f "$db/prisma/migrations/$name/migration.sql" > /dev/null
done
sql -t -A -f "$here/dump.sql" > "$work/second"
if ! cmp -s "$work/first" "$work/second"; then
    diff "$work/first" "$work/second" | head -40
    echo "a second run changed the data"
    exit 1
fi
check
echo "$scenario: ok"
