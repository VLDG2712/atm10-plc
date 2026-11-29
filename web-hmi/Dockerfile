FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY server.py PROTOCOL.md ./
COPY static ./static
# files copied from the host may be owner-only (600): make the app readable for the hmi user
RUN chmod -R a+rX /app && useradd -r -u 10001 hmi && mkdir -p /data && chown hmi /data
USER hmi
ENV DATA_DIR=/data
EXPOSE 8080
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8080", "--proxy-headers"]
# trusted proxy IP comes from FORWARDED_ALLOW_IPS in .env (uvicorn reads it natively)
