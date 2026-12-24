FROM python:3.12-slim
WORKDIR /app
COPY requirements-service.txt ./
RUN pip install --no-cache-dir -r requirements-service.txt \
 && useradd --system --uid 10001 --no-create-home waypoint && install -d -o waypoint /app/var
COPY waypoint ./waypoint
ENV WAYPOINT_SERVICE=1 WAYPOINT_DB=/app/var/service.db PYTHONDONTWRITEBYTECODE=1
USER waypoint
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/readyz', timeout=4)"]
CMD ["uvicorn", "waypoint.api:app", "--host", "0.0.0.0", "--port", "8000", "--timeout-graceful-shutdown", "20", "--no-server-header"]
