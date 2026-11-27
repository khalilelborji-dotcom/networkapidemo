FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi && npm cache clean --force
COPY --chown=node:node index.js crm.js callback.js i18n.js index.html networkAPICRM.html ./
USER node
EXPOSE 8080
CMD ["./node_modules/.bin/functions-framework", "--target=orangewebdemo", "--signature-type=http"]
