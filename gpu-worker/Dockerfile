# TG AI Ayrı GPU Çıkarım İşçisi (Cloud Run GPU / Harici GPU Sunucusu)
FROM python:3.11-slim

WORKDIR /worker
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
ENV PORT=8090

RUN pip install --no-cache-dir fastapi uvicorn pydantic torch transformers accelerate huggingface_hub

COPY server.py ./server.py
EXPOSE 8090
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8090"]
