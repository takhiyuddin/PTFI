FROM node:22-slim

WORKDIR /app

COPY package.json ./
COPY server.js index.html features.js features.css manifest.webmanifest sw.js ./
COPY lib ./lib

RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

EXPOSE 3000

CMD ["npm", "start"]
