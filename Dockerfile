FROM node:22-alpine

WORKDIR /app

COPY package.json server.mjs ./
COPY public ./public
COPY data ./data

ENV NODE_ENV=production
ENV HOST=0.0.0.0

EXPOSE 10000

CMD ["node", "server.mjs"]
