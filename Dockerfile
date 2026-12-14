
FROM node:22-slim AS base

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH

# Optional Debian mirror (e.g. http://mirror.arvancloud.ir) — deb.debian.org is very slow
# from the prod server, which made a cold build blow the deploy timeout. Empty = upstream.
ARG DEBIAN_MIRROR=""

# openssl + ca-certificates are required by Prisma's query engine.
RUN if [ -n "$DEBIAN_MIRROR" ]; then \
      sed -i "s|http://deb.debian.org|${DEBIAN_MIRROR}|g" /etc/apt/sources.list.d/debian.sources; \
    fi \
    && apt-get \
      -o Acquire::Retries=3 \
      -o Acquire::http::Timeout=30 \
      -o Acquire::https::Timeout=30 \
      update \
    && apt-get install -y --no-install-recommends \
      openssl \
      ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable

WORKDIR /app


# ---- full install (dev + prod) for the build ----
FROM base AS deps

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml prisma.config.ts ./
COPY prisma ./prisma

RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile


# ---- compile ----
FROM base AS build

COPY --from=deps /app/node_modules ./node_modules
COPY . .

RUN pnpm build


# ---- tooling ----
FROM base AS tooling

COPY --from=deps /app/node_modules ./node_modules
COPY . .

CMD ["sh", "-c", "pnpm prisma:push && pnpm prisma:seed"]


# ---- production-only dependencies ----
FROM base AS prod-deps

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml prisma.config.ts ./
COPY prisma ./prisma

RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile


# ---- runtime ----
FROM base AS runtime

ENV NODE_ENV=production

USER node

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node prisma ./prisma
COPY --chown=node:node prisma.config.ts package.json ./

EXPOSE 4000

CMD ["node", "dist/main"]
