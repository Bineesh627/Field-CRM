# The backend image: API, worker and migration job. Build from the backend folder.

FROM node:24-alpine AS manifests
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/shared-types/package.json shared/shared-types/
COPY shared/validation/package.json shared/validation/
COPY database/package.json database/
COPY api/package.json api/

FROM manifests AS build
RUN npm ci
COPY tsconfig.base.json ./
COPY shared shared
COPY database database
COPY api api
RUN npm run build

FROM manifests AS production-deps
RUN npm ci --omit=dev

FROM node:24-alpine AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=production-deps /app ./
COPY --from=build /app/shared/shared-types/dist shared/shared-types/dist
COPY --from=build /app/shared/validation/dist shared/validation/dist
COPY --from=build /app/database/dist database/dist
COPY database/migrations database/migrations
COPY --from=build /app/api/dist api/dist
USER node
CMD ["node", "api/dist/main.js"]
