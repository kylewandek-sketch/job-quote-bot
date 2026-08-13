# Build and run the job-quote-bot Express app.
FROM node:22-alpine

WORKDIR /app

# Install dependencies first so Docker can cache this layer.
COPY package.json package-lock.json ./
RUN npm ci

# Copy the source and compile TypeScript to dist/.
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Drop the dev dependencies now that the build is done.
RUN npm prune --omit=dev

EXPOSE 3000

CMD ["node", "dist/index.js"]
