FROM node:22-alpine AS build
WORKDIR /app/dashboard

# Copy only dashboard package files (self-contained, no monorepo deps)
COPY dashboard/package.json dashboard/package-lock.json ./

RUN npm ci

COPY dashboard/ .

RUN npm run build

FROM nginx:1.31-alpine AS production
COPY --from=build /app/dashboard/dist /usr/share/nginx/html
COPY dashboard/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 3000

# Liveness: the SPA shell is static; API readiness is enforced by nginx and
# the service healthchecks. Compose sets its own equivalent probe.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
