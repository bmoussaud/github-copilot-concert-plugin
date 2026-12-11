FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=8080

WORKDIR /app

COPY web/ web/
COPY com.github.copilot/extensions/concert-playlist-canvas/app.html \
     com.github.copilot/extensions/concert-playlist-canvas/concert-core.mjs \
     com.github.copilot/extensions/concert-playlist-canvas/http-security.mjs \
     com.github.copilot/extensions/concert-playlist-canvas/setlist.mjs \
     com.github.copilot/extensions/concert-playlist-canvas/

USER node
EXPOSE 8080
CMD ["node", "web/server.mjs"]
