FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY server/package.json server/package.json
COPY web/package.json web/package.json
RUN npm ci
COPY shared ./shared
COPY server ./server
COPY web ./web
RUN npm run build

FROM node:20-alpine
RUN apk add --no-cache git
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787
ENV DATA_DIR=/data
COPY package.json package-lock.json ./
COPY server/package.json server/package.json
COPY web/package.json web/package.json
RUN npm ci --omit=dev
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/web/dist ./web/dist
COPY --from=builder /app/shared ./shared
VOLUME ["/data"]
EXPOSE 8787
CMD ["npm", "start"]
