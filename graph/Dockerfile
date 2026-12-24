FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app

WORKDIR /app

COPY graph/requirements.txt /app/graph/requirements.txt
RUN pip install --no-cache-dir -r /app/graph/requirements.txt

COPY graph/ /app/graph/

CMD ["python", "-m", "graph.worker"]
