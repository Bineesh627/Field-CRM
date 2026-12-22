# Targets: `api` (API, worker and migration job) and `web` (admin app, field app and customer portal behind nginx).

FROM node:24-alpine AS manifests
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/validation/package.json packages/validation/
COPY infrastructure/database/package.json infrastructure/database/
COPY apps/backend/package.json apps/backend/
COPY apps/admin-web/package.json apps/admin-web/
COPY apps/field-pwa/package.json apps/field-pwa/
COPY apps/customer-portal/package.json apps/customer-portal/

FROM manifests AS build
RUN npm ci
COPY tsconfig.base.json ./
COPY packages packages
COPY infrastructure/database infrastructure/database
COPY apps/backend apps/backend
COPY apps/admin-web apps/admin-web
COPY apps/field-pwa apps/field-pwa
COPY apps/customer-portal apps/customer-portal
RUN npm run build

FROM manifests AS production-deps
RUN npm ci --omit=dev \
  --workspace @core-field/backend \
  --workspace @core-field/database \
  --workspace @core-field/shared-types \
  --workspace @core-field/validation

FROM node:24-alpine AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=production-deps /app ./
COPY --from=build /app/packages/shared-types/dist packages/shared-types/dist
COPY --from=build /app/packages/validation/dist packages/validation/dist
COPY --from=build /app/infrastructure/database/dist infrastructure/database/dist
COPY infrastructure/database/migrations infrastructure/database/migrations
COPY --from=build /app/apps/backend/dist apps/backend/dist
USER node
CMD ["node", "apps/backend/dist/main.js"]

FROM nginx:1.28-alpine AS web
COPY infrastructure/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/admin-web/dist /usr/share/nginx/html
COPY --from=build /app/apps/field-pwa/dist /usr/share/nginx/html/field
COPY --from=build /app/apps/customer-portal/dist /usr/share/nginx/html/portal
