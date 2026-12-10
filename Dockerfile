FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app/backend
COPY backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt \
    && useradd --create-home --uid 10001 groupflow \
    && mkdir -p /app/data/uploads \
    && chown -R groupflow:groupflow /app/data

COPY --chown=groupflow:groupflow backend/ /app/backend/
COPY --chown=groupflow:groupflow frontend/ /app/frontend/
USER groupflow

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
