# atm10-plc webapp: the web UI is built in a Node stage, the server runs on Python.
# Build and start with `docker compose up -d --build` (see README.md).

# ---------------------------------------------------------------- web UI
FROM node:22-slim AS ui
WORKDIR /ui
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run typecheck && npm run build

# ---------------------------------------------------------------- server
FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /app
COPY backend/requirements.txt ./
RUN pip install -r requirements.txt
COPY backend/app ./app
COPY PROTOCOL.md ./
COPY --from=ui /ui/dist ./static
# files copied from the host may be owner-only: make the app readable for the unprivileged user
RUN chmod -R a+rX /app && useradd -r -u 10001 plc && mkdir -p /data && chown plc /data
USER plc
ENV DATA_DIR=/data STATIC_DIR=/app/static
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD ["python", "-c", "import urllib.request,sys; sys.exit(urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=4).status != 200)"]
# FORWARDED_ALLOW_IPS (the reverse proxy's address) comes from .env; uvicorn reads it itself
CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8080", "--proxy-headers", "--ws-max-size", "1048576"]
