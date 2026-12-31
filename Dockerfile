FROM node:22-alpine
LABEL org.opencontainers.image.title="overleaf-mcp" \
      org.opencontainers.image.description="MCP server, admin pages and backups for self-hosted Overleaf Community Edition" \
      org.opencontainers.image.source="https://github.com/Kostic86/overleaf-mcp" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"
ENV NODE_ENV=production
WORKDIR /app
# latexdiff for create_diff_pdf (Perl script; the PDF is compiled by Overleaf)
COPY scripts/install-latexdiff.sh /tmp/
RUN apk add --no-cache perl \
 && sh /tmp/install-latexdiff.sh /usr/local/bin/latexdiff \
 && rm /tmp/install-latexdiff.sh
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY scripts ./scripts
USER node
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD wget -qO- http://127.0.0.1:${PORT:-8090}/health || exit 1
CMD ["node", "src/server.js"]
