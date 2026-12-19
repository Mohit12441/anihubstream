FROM node:22-alpine
RUN apk add --no-cache curl
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY api ./api
COPY lib ./lib
ENV PORT=8080
EXPOSE 8080
CMD ["node", "api/bridge.mjs"]
