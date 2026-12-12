# The camera relay: go2rtc with its API closed.
#
# go2rtc is the part of Home that holds one connection per camera and re-serves
# it to everybody watching without re-encoding anything. What it does not do is
# arrive with credentials on its API, and that API can add a stream that reads a
# file off the machine - so an open one on a home network is not something to
# ship. Its configuration comes only from a file, and Polaris cannot write a file
# into a volume on a machine it deploys to, so the entrypoint here writes that
# file from the environment Polaris already sets at install time.
#
# Pinned rather than tracking latest: this is a media server on somebody's own
# network, and an image that moves under a running house is how a camera stops
# working on a Tuesday for no reason anybody can trace.
FROM alexxit/go2rtc:1.9.15 AS go2rtc

# Only the go2rtc binary is taken from the release image. That image also ships
# a Python runtime, a media player and fonts for sources the relay never uses,
# and those carried most of its open advisories. What stays is what the relay
# runs: ffmpeg (the `#audio=` transcode for talking through a camera), bash for
# the entrypoint, and tini. Alpine is pinned to its minor, and `apk upgrade`
# picks up that branch's fixes on every rebuild.
FROM alpine:3.24
ARG POLARIS_OS_REFRESH=""
RUN echo "packages as of ${POLARIS_OS_REFRESH:-this build}" \
    && apk upgrade --no-cache && apk add --no-cache tini ffmpeg bash
COPY --from=go2rtc /usr/local/bin/go2rtc /usr/local/bin/go2rtc

COPY services/camera-relay/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 1984 8554 8555 8555/udp
VOLUME /config
WORKDIR /config

# tini stays in front, as in the release image, so a stopped container actually
# stops rather than waiting out a timeout.
ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
CMD ["go2rtc", "-config", "/config/go2rtc.yaml"]
