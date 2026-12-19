FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY ui ./ui
COPY data ./data
COPY scripts ./scripts

RUN mkdir -p /app/data/releases && chown -R node:node /app
USER node

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8764
ENV MCII_LISTEN_HOST=0.0.0.0
ENV MCII_PORT=8764
ENV NODE_OPTIONS=--max-old-space-size=512

EXPOSE 8764

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8764/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
