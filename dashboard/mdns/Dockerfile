# Tiny mDNS responder image. Runs on the host network (see docker-compose) so its
# multicast announcements reach the LAN and polaris.local resolves everywhere.
# Pinned to the Alpine minor, as the edge guard is: a bare `node:22-alpine` moves
# to a new Alpine release on its own, and the one it moved to shipped a busybox
# with high-severity advisories and no fix yet. `apk upgrade` below picks up the
# pinned branch's fixes on every rebuild.
FROM node:22-alpine3.24

WORKDIR /app
COPY package.json package-lock.json ./
# Then npm, yarn and corepack go: the responder runs one file, and they are
# where the image's reported vulnerabilities were. POLARIS_OS_REFRESH is changed
# by CI once a week (dashboard-publish.yml), so the `apk upgrade` here runs again
# then even though CI builds this image from a layer cache.
ARG POLARIS_OS_REFRESH=""
RUN echo "packages as of ${POLARIS_OS_REFRESH:-this build}" \
    && npm ci --omit=dev && npm cache clean --force \
    && apk upgrade --no-cache \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
        /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
        /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

# Every module, not a list: a list missed naming.mjs once, and the responder
# could not start.
COPY *.mjs ./

# Where this process publishes the host's LAN address for the dashboard. Owned by
# the runtime user here and in the web image, since Docker seeds a fresh named
# volume from whichever container mounts it first.
RUN mkdir -p /run/polaris-host && chown -R node:node /run/polaris-host

USER node
CMD ["node", "responder.mjs"]
