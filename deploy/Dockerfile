# syntax=docker/dockerfile:1.7

FROM docker:29-cli AS docker-cli

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY client ./client
COPY src ./src
RUN npm run build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
  && node node_modules/playwright/cli.js install --with-deps chromium \
  && chmod -R a+rX /ms-playwright \
  && npm cache clean --force \
  && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/dist ./dist
COPY seed-release ./seed-release
COPY seed-site ./seed-site

RUN mkdir -p /app/runtime \
  && chown -R node:node /app

USER node
EXPOSE 3000 4173
CMD ["node", "dist/server/index.js"]
