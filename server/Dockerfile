FROM node:22-bookworm-slim

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY src ./src

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/data
ENV MEDIA_DIR=/data/media

RUN mkdir -p /data/media && chown -R node:node /data
USER node

EXPOSE 3000
CMD ["node", "src/index.js"]
