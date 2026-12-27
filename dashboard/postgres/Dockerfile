# The database's image: the official one at the pinned release, with its Alpine
# packages brought up to date. The official tags are rebuilt only when Postgres or
# Alpine itself moves, so a fix Alpine ships for busybox or krb5 in between stays
# out of them for weeks; the image scans on every install kept reporting those.
#
# Stays on Postgres 16 and on the Alpine minor of the tag below: another major
# cannot read the data directory, and another Alpine minor can bring a different
# ICU, whose collations the existing indexes were built with.
FROM postgres:16.16-alpine3.24

LABEL org.opencontainers.image.source="https://github.com/FJRG2007/polaris"
LABEL org.opencontainers.image.description="Postgres for Polaris, with the Alpine fixes applied"

# POLARIS_OS_REFRESH is changed by CI once a week (dashboard-publish.yml), so the
# upgrade runs again then even when the base tag has not moved.
ARG POLARIS_OS_REFRESH=""
RUN echo "packages as of ${POLARIS_OS_REFRESH:-this build}" \
    && apk upgrade --no-cache
