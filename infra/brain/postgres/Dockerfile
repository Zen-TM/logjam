# The Postgres that prod runs, and local dev too (docker-compose.yml), so a
# config mistake shows up on a laptop first. Pinned to a 19 minor, on
# the Debian release stock `postgres:19` uses, so a dev volume made by the stock
# image has the same glibc (a different one changes the collation version).
# No arch-specific steps: it builds for linux/amd64 and linux/arm64 as is.
# A new major needs more than this line: docs/operations/brain.md ("Upgrading
# Postgres to a new major"). Guard: infra/scripts/rollback-compat-mirrors-ci.py.
# The server this image runs is this tag's version: tests/test.sh ("the server's
# version is the FROM line's") fails when a package lifts it.
FROM postgres:19.0-trixie

# The data stays where every mount in this repository puts it. 19's own default,
# /var/lib/postgresql/19/docker under a VOLUME at /var/lib/postgresql, is made for
# `pg_upgrade --link` inside one mount; major-upgrade.sh copies between two
# directories of the host's data volume instead, so nothing here moves. Because
# PGDATA is set, the official entrypoint skips its refusal to start when it finds
# a database at the old path. brain-entrypoint.sh reads the same variable.
ENV PGDATA=/var/lib/postgresql/data

# The base image already configures the PGDG apt repository. OLD_MAJOR is the
# transition's old major: its two packages are what major-upgrade.sh reads the
# old data with (docs/operations/brain.md, "Upgrading Postgres to a new major").
# Between upgrades the default is empty and the image carries one major; set it
# back to empty once prod has run on 19 for a while. The tests pass it as a build
# argument. Guard: tests/test.sh ("the image carries the Postgres majors it runs
# and OLD_MAJOR's default, no other").
ARG OLD_MAJOR=18
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl jq openssl pgbackrest postgresql-19-pgaudit \
    ${OLD_MAJOR:+postgresql-$OLD_MAJOR postgresql-$OLD_MAJOR-pgaudit} \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /etc/pgbackrest /etc/postgresql \
 && chown postgres:postgres /etc/pgbackrest

# The host's Docker Compose plugin (no AL2023 package): user data copies it out
# of this image, so a replacement instance boots with only AWS reachable.
# Not used inside the container.
COPY --from=docker/compose-bin:v2.40.3@sha256:e39da8206cc48c6e2c99ce371935eef9d7eff7db600a993fd357de8b75621edf /docker-compose /usr/local/lib/brain/docker-compose

COPY postgresql.conf pg_hba.prod.conf pg_hba.dev.conf pg_ident.conf /etc/postgresql/
COPY brain-lib.sh pgbackrest-conf.sh /usr/local/lib/brain/
COPY brain-entrypoint.sh /usr/local/bin/
COPY initdb/ /docker-entrypoint-initdb.d/
COPY task-lib.sh drill.sh major-upgrade.sh /usr/local/lib/brain/

ENTRYPOINT ["brain-entrypoint.sh"]
CMD ["postgres"]
