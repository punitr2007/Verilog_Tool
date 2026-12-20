# Simulation server for the hosted site: Icarus Verilog + GHDL behind the Express API.
# Runs in public mode: only /api/health and /api/simulate, no access to the disk.
#   docker build -t hdl-eda-studio-server .
#   docker run --rm -p 8080:8080 -e ALLOWED_ORIGINS=https://punitr2007.github.io hdl-eda-studio-server
FROM node:20-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends iverilog ghdl \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js ./
COPY lib ./lib
COPY public ./public

# Simulations run as an unprivileged user in per-request temporary folders.
RUN useradd --system --create-home sim
USER sim

ENV NODE_ENV=production \
    PUBLIC_MODE=1 \
    HOST=0.0.0.0 \
    PORT=8080
EXPOSE 8080
# Cap processes and file size per container, so a runaway testbench cannot fill the disk.
CMD ["bash", "-c", "ulimit -u 256 -f 65536 && exec node server.js"]
