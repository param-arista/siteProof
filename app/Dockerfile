# SiteProof — scanner + web UI. Uses Playwright's image, which ships Chromium
# and its system libraries; Lighthouse and the checks use the same browser.
FROM mcr.microsoft.com/playwright:v1.66.1-noble

WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4310 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm i --no-save tsx@4

COPY tsconfig.json ./
COPY src ./src
COPY public ./public

# Scan results and screenshots live here; mount a volume to keep them.
RUN mkdir -p /app/data && chown -R pwuser:pwuser /app
USER pwuser
VOLUME ["/app/data"]
EXPOSE 4310

# Set SITEPROOF_SECRET (32+ random chars) so saved site passwords survive restarts.
CMD ["npx", "tsx", "src/server/index.ts"]
