# PostgreSQL 16 with PostGIS, for local development and CI.
# Build from the repository root: docker build -f infra/docker/db.Dockerfile .
# The postgis/postgis images are rebuilt every Monday. Only the newest PostGIS minor version is
# updated, so update the tag and digest together. See docs/decisions.md.
FROM postgis/postgis:16-3.7@sha256:16f09f89905f972ad7ad612a7990169e62461d0640ad6847e55ac8c9615f7854 AS postgis

# The image normally starts as root and uses gosu to switch to the postgres user. This image starts
# as that user, so gosu is never needed and is removed.
FROM postgis AS files
RUN rm /usr/local/bin/gosu

# Copying the files into an empty image means gosu's file isn't kept in a lower layer either. The
# settings below repeat the PostGIS image's, except GOSU_VERSION and the user.
FROM scratch
COPY --from=files / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/postgresql/16/bin \
  LANG=en_US.utf8 \
  PG_MAJOR=16 \
  PG_VERSION=16.16-1.pgdg13+1 \
  PGDATA=/var/lib/postgresql/data \
  POSTGIS_MAJOR=3 \
  POSTGIS_VERSION=3.7.0+dfsg-1.pgdg13+2
# update-postgis.sh reads POSTGIS_VERSION, so the build stops if a version above is out of date.
RUN test "$PG_VERSION" = "$(dpkg-query -W -f '${Version}' postgresql-$PG_MAJOR)" \
  && test "$POSTGIS_VERSION" = "$(dpkg-query -W -f '${Version}' postgresql-$PG_MAJOR-postgis-$POSTGIS_MAJOR)"
VOLUME /var/lib/postgresql/data
USER postgres
ENTRYPOINT ["docker-entrypoint.sh"]
STOPSIGNAL SIGINT
EXPOSE 5432
CMD ["postgres"]
