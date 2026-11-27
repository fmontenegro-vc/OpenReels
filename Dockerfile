FROM nvidia/cuda:12.8.1-cudnn-runtime-ubuntu24.04

ENV DEBIAN_FRONTEND=noninteractive

# Install Node.js 22, pnpm, ffmpeg, and Chrome Headless Shell shared libs
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    gnupg \
    ffmpeg \
    libnss3 \
    libdbus-1-3 \
    libatk1.0-0 \
    libgbm-dev \
    libasound2t64 \
    libxrandr2 \
    libxkbcommon-dev \
    libxfixes3 \
    libxcomposite1 \
    libxdamage1 \
    libatk-bridge2.0-0 \
    libcups2 \
  && mkdir -p /etc/apt/keyrings \
  && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
  && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" | tee /etc/apt/sources.list.d/nodesource.list \
  && apt-get update && apt-get install -y --no-install-recommends nodejs \
  && corepack enable pnpm \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Allow native build scripts & install dependencies (forcing onnxruntime-node 1.24.3 to avoid 1.21.0 404)
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY web/package.json ./web/
ENV pnpm_config_dangerously_allow_all_builds=true
RUN pnpm install --no-frozen-lockfile --filter=!docs

# Install Chrome Headless Shell for Remotion rendering
RUN npx remotion browser ensure

# Copy full source
COPY . .

# Build frontend
RUN pnpm --filter ./web exec vite build

# Create directories
RUN mkdir -p /output /app/jobs

# Default: CLI mode (backwards compatible)
ENTRYPOINT ["npx", "tsx", "src/index.ts", "--yes", "-o", "/output"]