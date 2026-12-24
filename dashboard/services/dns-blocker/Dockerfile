# The network ad blocker: Blocky, reading the configuration Polaris renders.
#
# Polaris writes the whole configuration (lists, allowed and blocked names,
# upstream resolvers, local records) from its own screens, and it cannot write a
# file onto the machine it deploys to. So the configuration travels base64-encoded
# in one environment variable - a file's contents have newlines, which the host
# daemon refuses in an environment value - and the entrypoint writes it out. The
# stock image is built from scratch with no shell to do that, so its binary is
# copied onto a small base that has one.
#
# Pinned to a release rather than tracking latest: the resolver every device in
# the house asks is the last thing that should change under it without anybody
# choosing to. The release is compiled here from its tagged source, checked
# against the commit pinned in docker/go-tools/build.sh, with a current Go and
# patched libraries, rather than copied out of the released image, whose binary
# carries the Go and the libraries that release locked.
FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine3.25 AS go-tools
RUN apk add --no-cache git
ARG TARGETARCH
COPY docker/go-tools/build.sh /go-tools/build.sh
RUN OUT=/out sh /go-tools/build.sh blocky

FROM alpine:3.25
# Changed by CI once a week (dashboard-publish.yml), so the `apk upgrade` below
# runs again then even when a layer cache holds an older one.
ARG POLARIS_OS_REFRESH=""
RUN echo "packages as of ${POLARIS_OS_REFRESH:-this build}" \
    && apk upgrade --no-cache && apk add --no-cache ca-certificates tzdata \
    && mkdir -p /app/cache /logs \
    && chown -R 100:100 /app /logs
COPY --from=go-tools /out/blocky /app/blocky
COPY services/dns-blocker/entrypoint.sh /polaris-entrypoint.sh
RUN chmod +x /polaris-entrypoint.sh

USER 100
WORKDIR /app
ENV BLOCKY_CONFIG_FILE=/app/config.yml
ENTRYPOINT ["/polaris-entrypoint.sh"]
CMD ["/app/blocky"]
HEALTHCHECK --start-period=1m --timeout=3s CMD ["/app/blocky", "healthcheck"]
