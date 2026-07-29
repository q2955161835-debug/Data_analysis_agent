FROM python:3.12-slim

WORKDIR /srv/server

COPY server/ ./
COPY sandbox/ /srv/sandbox/

RUN pip install --no-cache-dir .

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
