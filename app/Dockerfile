# SiteProof — scanner + web UI. Uses Playwright's image, which ships Chromium
# and its system libraries; Lighthouse and the checks use the same browser.
FROM mcr.microsoft.com/playwright:v1.66.1-noble

WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4310 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

COPY package.json package-lock.json ./
# browsers come from the image
RUN npm ci --include=dev --ignore-scripts && npm cache clean --force

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY public ./public
# compile to plain JavaScript (no TypeScript runner in memory), then drop dev deps
RUN npm run build && npm prune --omit=dev

# Scan results and screenshots (lost on restart unless a disk is mounted here).
RUN mkdir -p /app/data && chown -R pwuser:pwuser /app
USER pwuser
EXPOSE 4310

# Set SITEPROOF_SECRET (32+ random chars) so saved site passwords survive restarts.
CMD ["node", "dist/server/index.js"]
