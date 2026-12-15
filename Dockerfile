FROM node:24.19.0-slim AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig*.json nest-cli.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24.19.0-slim AS runner

WORKDIR /app

# utilisateur non-root UID 1000
RUN usermod -l user -d /home/user -m node && groupmod -n user node

# pas de modèle local embarqué : EMBEDDINGS_PROVIDER=cloudflare en production (le fournisseur local est une dépendance de développement)
ENV NODE_ENV=production \
    HOME=/home/user

COPY --from=builder --chown=1000:1000 /app/package.json ./
COPY --from=builder --chown=1000:1000 /app/node_modules ./node_modules
COPY --from=builder --chown=1000:1000 /app/dist ./dist

USER user

CMD ["node", "dist/main.js"]
