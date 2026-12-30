FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --chown=node:node src ./src
RUN mkdir -p /app/var/artifacts && chown -R node:node /app/var
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["node", "src/deploy/render-runner.js"]
