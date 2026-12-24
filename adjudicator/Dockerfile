FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app

WORKDIR /app

COPY adjudicator/requirements.txt /app/adjudicator/requirements.txt
RUN pip install --no-cache-dir -r /app/adjudicator/requirements.txt

COPY shared /app/shared
COPY adjudicator /app/adjudicator

CMD ["python", "-m", "adjudicator.worker"]
