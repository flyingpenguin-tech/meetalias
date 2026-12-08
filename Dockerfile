FROM node:26-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# build only loads route modules; the real DATABASE_URL comes at runtime (this stage is discarded)
RUN DATABASE_URL=postgres://build-only/none npm run build

# Runtime: Next's standalone server and the files it traced. No npm, no dev dependencies, not root.
FROM node:26-alpine
# package managers aren't needed to run and carry most of the image's CVEs
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg
WORKDIR /app
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=root:root /app/.next/standalone ./
COPY --from=build --chown=root:root /app/.next/static ./.next/static
COPY --from=build --chown=root:root /app/public ./public
COPY --from=build --chown=root:root /app/db ./db
COPY --from=build --chown=root:root /app/scripts/migrate.mjs /app/scripts/add-brand.mjs /app/scripts/setup-link.mjs ./scripts/
# the migration needs the postgres driver on disk (Next bundles it into the server); it has no dependencies of its own
COPY --from=build --chown=root:root /app/node_modules/postgres ./node_modules/postgres
USER node
EXPOSE 3000
# the schema is applied by a separate one-off command: docker compose run --rm migrate
CMD ["node", "server.js"]
