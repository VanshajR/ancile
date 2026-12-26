FROM node:26-slim
ENV NODE_ENV=production DATABASE_PATH=/data/ancile.db
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY apps/bot/package.json apps/bot/
RUN npm ci --omit=dev
COPY packages packages
COPY apps apps
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
CMD ["node", "apps/bot/src/index.ts"]
