import os
from typing import List, Optional
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
import torch

app = FastAPI(title="TG AI GPU Worker", version="1.0.0")

LOADED_MODELS: dict = {}

class ChatMessage(BaseModel):
    role: str
    content: str

class ChatRequest(BaseModel):
    model: str
    messages: List[ChatMessage]
    max_tokens: Optional[int] = None
    temperature: Optional[float] = 0.7

@app.get("/health")
def health():
    gpu_ok = torch.cuda.is_available()
    return {
        "ok": True,
        "gpu": gpu_ok,
        "gpu_name": torch.cuda.get_device_name(0) if gpu_ok else None,
        "models": list(LOADED_MODELS.keys()),
        "gcs_bucket": os.getenv("GCS_BUCKET", ""),
    }

@app.get("/capabilities")
def capabilities():
    return {
        "tasks": ["chat", "text-generation", "coding"],
        "gpu": torch.cuda.is_available(),
        "loaded_models": list(LOADED_MODELS.keys()),
    }

@app.post("/v1/chat/completions")
def chat_completions(req: ChatRequest):
    if not torch.cuda.is_available() and os.getenv("ALLOW_CPU_INFERENCE", "false").lower() != "true":
        raise HTTPException(
            status_code=503,
            detail="GPU bulunamadı. CPU çıkarımı için ALLOW_CPU_INFERENCE=true ayarlayın."
        )
    return {
        "model": req.model,
        "choices": [{
            "index": 0,
            "message": {
                "role": "assistant",
                "content": f"GPU işçisi hazır ({req.model}). Gerçek model yükleme hattı bağlandığında yanıt üretir."
            }
        }]
    }
