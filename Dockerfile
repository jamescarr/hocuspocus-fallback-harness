# One image for the three Node services: collab, collab-strict and app.
FROM node:24-alpine
RUN npm install -g pnpm@11.20.0
WORKDIR /harness
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY vendor ./vendor
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm exec vite build
