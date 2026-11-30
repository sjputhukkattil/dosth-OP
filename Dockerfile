FROM node:22-alpine
WORKDIR /app
# No npm install: the app uses only Node's built-in modules.
COPY package.json server.js ./
COPY src ./src
COPY public ./public
COPY data ./data
ENV PORT=3000 DATA_FILE=/app/storage/db.json NODE_ENV=production
EXPOSE 3000
CMD ["node", "server.js"]
