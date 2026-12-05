FROM python:3.12-slim
WORKDIR /app
COPY requirements-service.txt ./
RUN pip install --no-cache-dir -r requirements-service.txt
COPY waypoint ./waypoint
ENV WAYPOINT_SERVICE=1 WAYPOINT_DB=/app/var/service.db
RUN mkdir -p /app/var
EXPOSE 8000
CMD ["uvicorn", "waypoint.api:app", "--host", "0.0.0.0", "--port", "8000"]
