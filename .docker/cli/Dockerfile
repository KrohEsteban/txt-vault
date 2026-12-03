# Toolchain for the checks in this repository. It builds no product and runs no
# service: the single-file artefact is produced by `make dist` on the host or in
# this container. Packages install as root because that is how an image is built;
# the cli stage drops to 1000:1000, matching the compose service, so files written
# through a bind mount stay host-owned even under a bare `docker run`.
FROM node:24.21.0-alpine3.24 AS bundle

WORKDIR /build

# Only what `make vendor` needs: bash for the recipes, coreutils for the hash
# tools, curl and ca-certificates for the pinned download.
RUN apk add --no-cache bash ca-certificates coreutils curl make

COPY Makefile ./Makefile
COPY vendor/CHECKSUMS ./vendor/CHECKSUMS

# The bundle lands outside /workspace so the compose bind mount cannot mask it.
RUN make --no-print-directory vendor AGE_BUNDLE=/opt/vendor/age-0.3.1.min.js

FROM node:24.21.0-alpine3.24 AS cli

LABEL org.opencontainers.image.title="txt-vault cli" \
      org.opencontainers.image.description="Check toolchain for the txt-vault repository" \
      org.opencontainers.image.licenses="MIT"

RUN apk add --no-cache bash ca-certificates coreutils curl git make \
 && git config --system --add safe.directory /workspace

COPY --from=bundle /opt/vendor /opt/vendor

# `make vendor` inside the container must be able to repair the in-image copy.
RUN chown -R 1000:1000 /opt/vendor

ENV AGE_BUNDLE=/opt/vendor/age-0.3.1.min.js

# Not root: a bare `docker run -v …:/workspace` must not write root-owned files.
USER 1000:1000

WORKDIR /workspace
