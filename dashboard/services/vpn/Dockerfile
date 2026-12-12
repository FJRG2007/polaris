# The VPN: Headscale, the self-hosted Tailscale control server, reading the
# configuration Polaris renders.
#
# Polaris writes the whole configuration (its address, the tailnet's DNS) from
# its own screens and cannot write a file onto the machine it deploys to, so the
# configuration travels base64-encoded in one environment variable - a file's
# contents have newlines, which the host daemon refuses in an environment value -
# and the entrypoint writes it out. The upstream image is distroless with no
# shell to do that, so the released binary is put onto a small base that has one.
#
# Pinned to a release rather than tracking latest: every device on the tailnet
# talks to this server, and the control protocol is the last thing that should
# change under them without anybody choosing to. The release is compiled here
# from its tagged source, checked against the commit pinned in
# docker/go-tools/build.sh, with a current Go and patched libraries: the released
# binary carries the Go and the libraries that release locked, which is where
# this image's findings were. The binary still reports the release's own version.
FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine3.25 AS go-tools
RUN apk add --no-cache git
ARG TARGETARCH
COPY docker/go-tools/build.sh /go-tools/build.sh
RUN OUT=/out sh /go-tools/build.sh headscale

FROM alpine:3.25
# Changed by CI once a week (dashboard-publish.yml), so the `apk upgrade` below
# runs again then even when a layer cache holds an older one.
ARG POLARIS_OS_REFRESH=""
RUN set -eu; \
    echo "packages as of ${POLARIS_OS_REFRESH:-this build}"; \
    apk upgrade --no-cache; apk add --no-cache ca-certificates tzdata; \
    mkdir -p /etc/headscale /var/lib/headscale /var/run/headscale
COPY --from=go-tools /out/headscale /usr/local/bin/headscale
COPY services/vpn/entrypoint.sh /polaris-entrypoint.sh
RUN chmod +x /polaris-entrypoint.sh

# The database, the server's noise key and everything else it keeps. Polaris
# mounts a volume here so a redeploy (every saved setting is one) keeps every
# device signed in.
VOLUME /var/lib/headscale
EXPOSE 8080
ENV HEADSCALE_CONFIG=/etc/headscale/config.yaml
ENTRYPOINT ["/polaris-entrypoint.sh"]
CMD ["headscale", "serve"]
HEALTHCHECK --start-period=30s --timeout=3s CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/health"]
