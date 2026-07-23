FROM node:20-alpine
WORKDIR /app
COPY api/package*.json ./
RUN npm install
COPY api ./api
WORKDIR /app/api
EXPOSE 4000
CMD ["npm", "run", "dev"]
