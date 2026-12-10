# Optional container image. The primary deploy path is systemd (see DEPLOY_AGENT.md).
# Uses the official Playwright image so Chromium is present.
FROM mcr.microsoft.com/playwright:v1.64.1-noble

WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm db:generate && pnpm build

ENV NODE_ENV=production
EXPOSE 3000
CMD ["pnpm", "start"]