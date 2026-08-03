FROM node:20-slim

WORKDIR /app

# System tools used by the healthcheck
RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/*

# Install runtime deps only (vitest/typescript are devDependencies and excluded by --omit=dev)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Copy source
COPY src ./src
COPY public ./public
COPY tsconfig.json ./

ENV NODE_ENV=production
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD curl -fsS http://localhost:3000/health || exit 1

CMD ["npx", "tsx", "src/server.ts"]
