# Librairie Kœur — production image (Node.js server + built frontend + Neon via DATABASE_URL)
# Build:  docker build -t librairie-koeur .
# Run:    docker run --env-file .env -p 3000:3000 librairie-koeur
# Only private/books/ (catalog PDFs) is copied into the runtime image.
# private/data/ (legacy store.json), backups and any other private files
# are never included (see .dockerignore + the explicit COPY whitelist below).
# For larger catalogs, mount the PDFs as a volume or object storage instead.

FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
COPY --from=build /app/private/books ./private/books
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/package.json ./package.json
EXPOSE 3000
CMD ["node", "dist-server/server.mjs"]
