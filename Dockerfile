# Recipe for running the app on a hosting service (Railway, Fly.io, Render, ...).
# They read this file automatically; you don't need to run Docker yourself.

FROM node:22-slim
WORKDIR /app

# Install the libraries first (this step is cached, so later builds are quicker).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server ./server
COPY public ./public

# Your data lives in /data. Attach a "volume" there so it survives updates.
ENV NODE_ENV=production DATA_DIR=/data
EXPOSE 3000
CMD ["node", "server/index.js"]
