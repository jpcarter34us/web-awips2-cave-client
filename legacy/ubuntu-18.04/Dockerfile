# Same image as ../../Dockerfile on Debian 11 (glibc 2.31). Newer glibc uses system calls (clone3) that
# older Docker/libseccomp on Ubuntu 18.04 rejects, which shows up as "can't start new thread".
# Builds without BuildKit. Keep in step with ../../Dockerfile.

# Client
FROM node:22-bullseye-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
# Named paths only: docker-compose v1 does not reliably honour .dockerignore, and a host node_modules
# must not replace the one installed above.
COPY web/index.html web/tsconfig.json web/vite.config.ts ./
COPY web/public/ public/
COPY web/src/ src/
COPY web/test/ test/
RUN npm test && npm run build

# Gateway, which also serves the client
FROM python:3.13-slim-bullseye
# Fewer malloc arenas: decoding threads otherwise leave a lot of freed memory unreturned.
ENV MALLOC_ARENA_MAX=2 PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 BIND=0.0.0.0 PORT=8765
WORKDIR /app
COPY server/requirements.txt server/
# numpy 2.3+ may need newer CPU features than old hosts or generic VM CPU models offer.
RUN pip install --no-cache-dir -r server/requirements.txt "numpy<2.3"
COPY server/*.py server/*.json server/
COPY --from=web /web/dist web/dist
COPY README.md THIRD_PARTY_LICENSE_AWIPS.txt ./
# The cache directory must belong to the runtime user before a volume is mounted on it.
RUN useradd --uid 10001 --no-create-home webcave && mkdir -p server/cache && chown webcave server/cache
USER webcave
VOLUME /app/server/cache
EXPOSE 8765
# Checks the gateway only: an EDEX outage should not mark the container unhealthy.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD ["python", "-c", "import os,urllib.request as u; u.urlopen(f'http://127.0.0.1:{os.environ[\"PORT\"]}/', timeout=4)"]
CMD ["python", "server/run.py"]
