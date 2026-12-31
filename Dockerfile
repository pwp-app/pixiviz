# syntax=docker/dockerfile:1
FROM node:26.15.1-alpine AS build
WORKDIR /build
RUN npm install --ignore-scripts --no-save --no-audit --no-fund esbuild@0.28.2
COPY scripts/build-services.mjs scripts/
COPY core/ core/
COPY services/ services/
COPY migrations/*_pixiv.sql migrations/
RUN node scripts/build-services.mjs

FROM node:26.15.1-alpine AS base
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY LICENSE moderation/lexicon/konsheng.LICENSE /usr/share/doc/pixiviz/
EXPOSE 8080

FROM base AS image-proxy
RUN npm install --ignore-scripts --no-save --no-audit --no-fund sharp@0.35.5 \
    && node --input-type=module -e "import sharp from 'sharp'; if (!sharp.versions.webp || !sharp.versions.aom) process.exit(1)"
COPY --from=build /build/dist/image-proxy.mjs /app/server.mjs
USER node
HEALTHCHECK --interval=30s --timeout=5s CMD wget -U Pixiviz-Health/1.0 -q -O /dev/null http://127.0.0.1:8080/image/health || exit 1
CMD ["node", "server.mjs"]

FROM base AS api
ENV DATA_DIR=/data
RUN mkdir /data && chown node:node /data
COPY --from=build /build/dist/api.mjs /app/server.mjs
USER node
HEALTHCHECK --interval=30s --timeout=5s CMD wget -U Pixiviz-Health/1.0 -q -O /dev/null http://127.0.0.1:8080/v1/ping || exit 1
CMD ["node", "server.mjs"]
