# The frontend image, for hosting without Vercel: the three apps behind nginx. Build from the frontend folder.

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/shared-types/package.json shared/shared-types/
COPY shared/validation/package.json shared/validation/
COPY admin-web/package.json admin-web/
COPY field-pwa/package.json field-pwa/
COPY customer-portal/package.json customer-portal/
RUN npm ci
# The browser code keeps these from the moment it is built. VITE_BASE_DOMAIN must equal the API's BASE_DOMAIN.
ARG VITE_BASE_DOMAIN=localhost
ARG VITE_MAP_TILE_URL
ARG VITE_MAP_ATTRIBUTION
COPY tsconfig.base.json ./
COPY shared shared
COPY design design
COPY admin-web admin-web
COPY field-pwa field-pwa
COPY customer-portal customer-portal
RUN npm run build

FROM nginx:1.28-alpine AS web
# Where the backend is. Set it when the container starts.
ENV API_UPSTREAM=http://api:3000
# Lets the image fill in the name servers of the machine it runs on.
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
COPY docker/nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=build /app/admin-web/dist /usr/share/nginx/html
COPY --from=build /app/field-pwa/dist /usr/share/nginx/html/field
COPY --from=build /app/customer-portal/dist /usr/share/nginx/html/portal
