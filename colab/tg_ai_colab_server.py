# -*- coding: utf-8 -*-
"""
TG AI — Google Colab GPU / CPU Çıkarım Sunucusu (FastAPI + Transformers + Cloudflare Tunnel)

Bu dosya TG AI uygulamasının Google Colab üzerinde kendi ücretsiz T4 GPU'nuzla (veya CPU ile)
büyük açık kaynak Hugging Face modellerini çalıştırması için hazırlanmıştır.

Özellikler:
- Otomatik GPU / VRAM / RAM / Disk denetimi ve CPU yedekleme
- CUDA varsa 4-bit (bitsandbytes) kuantizasyon desteği (T4 15 GB VRAM'de 7B–8B modeller için)
- Transformers 4.x ve 5.x ile tam uyumlu (`dtype` / `torch_dtype` otomatik algılama)
- Arka planda yükleme (`POST /api/load` -> `GET /api/status`) sayesinde Cloudflare zaman aşımı olmaz
- Aynı anda yalnızca 1 aktif model (yeni model yüklemeden önce önceki model bellekten temizlenir)
- Gerçek SSE akışlı sohbet (`/api/chat` ve OpenAI uyumlu `/v1/chat/completions`)
- Üretim durdurma (`POST /api/stop`) ve bellek boşaltma (`POST /api/unload`)
- Güvenli rastgele Bearer anahtarı (`hmac.compare_digest`) + repo_id doğrulama
- Hesap/token gerektirmeyen ücretsiz Cloudflare Quick Tunnel (`trycloudflare.com`)
"""

from __future__ import annotations

import gc
import hmac
import inspect
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import threading
import time
import traceback
from pathlib import Path
from typing import Any, AsyncGenerator, Dict, List, Optional

import psutil
import torch
import uvicorn
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from huggingface_hub import model_info, snapshot_download
from huggingface_hub.constants import HF_HUB_CACHE
from huggingface_hub.utils import GatedRepoError, RepositoryNotFoundError
from pydantic import BaseModel, Field
from transformers import (
    AutoModelForCausalLM,
    AutoTokenizer,
    StoppingCriteria,
    StoppingCriteriaList,
    TextIteratorStreamer,
)

# ---------------------------------------------------------------------------
# Yapılandırma & Güvenlik
# ---------------------------------------------------------------------------
API_KEY = (
    os.environ.get("TG_AI_API_KEY")
    or os.environ.get("Colab_API_Key")
    or os.environ.get("COLAB_API_KEY")
    or secrets.token_urlsafe(24)
)
DEFAULT_PORT = int(os.environ.get("TG_AI_PORT", "8000"))
REPO_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._-]*$")
ALLOWED_QUANT = {"auto", "4bit", "8bit", "fp16", "fp32"}

try:
    import bitsandbytes  # noqa: F401
    from transformers import BitsAndBytesConfig

    HAS_BNB = torch.cuda.is_available()
except Exception:
    BitsAndBytesConfig = None  # type: ignore[assignment]
    HAS_BNB = False


# ---------------------------------------------------------------------------
# Sunucu Durumu (Thread-safe)
# ---------------------------------------------------------------------------
class ServerState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.model: Any = None
        self.tokenizer: Any = None
        self.model_id: Optional[str] = None
        self.loading_model: Optional[str] = None
        self.quantization: Optional[str] = None
        self.device_label: str = "cpu"
        self.status: str = "idle"  # idle | downloading | loading | ready | generating | error
        self.progress: int = 0
        self.message: str = "Model yüklenmeye hazır."
        self.error: Optional[str] = None
        self.loaded_at: Optional[float] = None
        self.last_latency_ms: Optional[int] = None
        self.stop_event = threading.Event()
        self.is_loading: bool = False
        self.is_generating: bool = False


STATE = ServerState()


class EventStopCriteria(StoppingCriteria):
    """POST /api/stop çağrıldığında üretimi temiz şekilde sonlandırır."""

    def __init__(self, stop_event: threading.Event) -> None:
        super().__init__()
        self.stop_event = stop_event

    def __call__(self, input_ids: torch.LongTensor, scores: torch.FloatTensor, **kwargs: Any) -> bool:
        return self.stop_event.is_set()


def get_system_metrics() -> Dict[str, Any]:
    """GPU, VRAM, RAM ve Disk bilgisini güvenli şekilde toplar."""
    vm = psutil.virtual_memory()
    disk = shutil.disk_usage("/")
    gpu_info: Dict[str, Any] = {
        "cuda_available": bool(torch.cuda.is_available()),
        "gpu_name": None,
        "vram_total_mb": 0,
        "vram_used_mb": 0,
        "vram_free_mb": 0,
    }
    if torch.cuda.is_available():
        try:
            props = torch.cuda.get_device_properties(0)
            free_b, total_b = torch.cuda.mem_get_info(0)
            used_b = max(0, total_b - free_b)
            gpu_info.update(
                {
                    "gpu_name": props.name,
                    "vram_total_mb": round(total_b / (1024 * 1024)),
                    "vram_used_mb": round(used_b / (1024 * 1024)),
                    "vram_free_mb": round(free_b / (1024 * 1024)),
                }
            )
        except Exception:
            gpu_info["gpu_name"] = "CUDA GPU"

    return {
        **gpu_info,
        "ram_total_mb": round(vm.total / (1024 * 1024)),
        "ram_available_mb": round(vm.available / (1024 * 1024)),
        "disk_free_gb": round(disk.free / (1024 ** 3), 2),
        "bitsandbytes_available": HAS_BNB,
        "torch_version": torch.__version__,
    }


def free_model_memory() -> None:
    """Önceki modeli RAM/VRAM'den güvenli biçimde temizler."""
    if STATE.model is not None:
        try:
            del STATE.model
        except Exception:
            pass
        STATE.model = None
    if STATE.tokenizer is not None:
        try:
            del STATE.tokenizer
        except Exception:
            pass
        STATE.tokenizer = None
    STATE.model_id = None
    STATE.quantization = None
    STATE.loaded_at = None
    gc.collect()
    if torch.cuda.is_available():
        try:
            torch.cuda.empty_cache()
            torch.cuda.ipc_collect()
        except Exception:
            pass


def build_status_payload() -> Dict[str, Any]:
    with STATE.lock:
        base = {
            "status": STATE.status,
            "progress": STATE.progress,
            "message": STATE.message,
            "error": STATE.error,
            "active_model": STATE.model_id,
            "loading_model": STATE.loading_model,
            "quantization": STATE.quantization,
            "device": STATE.device_label,
            "is_loading": STATE.is_loading,
            "is_generating": STATE.is_generating,
            "loaded_at": STATE.loaded_at,
            "last_latency_ms": STATE.last_latency_ms,
        }
    return {**base, "hardware": get_system_metrics()}


def verify_api_key(authorization: Optional[str] = Header(default=None)) -> None:
    """Sabit zamanlı Bearer anahtarı doğrulaması."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=401,
            detail="Yetkisiz erişim: Geçerli 'Authorization: Bearer <API_KEY>' başlığı gerekli.",
        )
    token = authorization[len("Bearer ") :].strip()
    if not token or not hmac.compare_digest(token, API_KEY):
        raise HTTPException(status_code=403, detail="API anahtarı geçersiz.")


def validate_repo_id(repo_id: str) -> str:
    clean = repo_id.strip()
    if not REPO_ID_RE.match(clean) or ".." in clean:
        raise HTTPException(
            status_code=400,
            detail="Geçersiz Hugging Face model kimliği. Örnek format: Qwen/Qwen2.5-3B-Instruct",
        )
    return clean


def _dtype_kwarg_name(fn: Any) -> str:
    """Transformers 4.x (`torch_dtype`) ve 5.x (`dtype`) uyumluluğu."""
    try:
        sig = inspect.signature(fn)
        if "dtype" in sig.parameters:
            return "dtype"
    except Exception:
        pass
    return "torch_dtype"


def _hf_repo_cache_bytes(repo_id: str) -> int:
    """Hugging Face önbelleğindeki indirilen gerçek bayt sayısını (.incomplete dahil) hesaplar."""
    folder_name = "models--" + repo_id.replace("/", "--")
    blobs_dir = Path(HF_HUB_CACHE) / folder_name / "blobs"
    if not blobs_dir.exists():
        return 0
    total = 0
    try:
        for entry in blobs_dir.iterdir():
            if entry.is_file() or entry.is_symlink():
                try:
                    total += entry.stat().st_size
                except OSError:
                    pass
    except OSError:
        pass
    return total


def _estimate_repo_weight_bytes(info: Any) -> int:
    """model_info(files_metadata=True) üzerinden indirilecek gerçek toplam boyutu tahmin eder."""
    ignore_exts = (".gguf", ".onnx", ".onnx_data", ".msgpack", ".h5", ".ot", ".tflite")
    siblings = getattr(info, "siblings", None) or []
    total = 0
    for s in siblings:
        fname = getattr(s, "rfilename", "") or ""
        low = fname.lower()
        if low.startswith("original/") or low.endswith(ignore_exts):
            continue
        size = getattr(s, "size", None)
        if isinstance(size, (int, float)) and size > 0:
            total += int(size)
    return total


def _load_model_worker(repo_id: str, quantization: str, trust_remote_code: bool, hf_token: Optional[str]) -> None:
    """Arka planda gerçek ilerlemeli model indirme ve yükleme işçisi."""
    dl_stop = threading.Event()
    load_stop = threading.Event()
    try:
        with STATE.lock:
            STATE.is_loading = True
            STATE.loading_model = repo_id
            STATE.error = None
            STATE.status = "downloading"
            STATE.progress = 5
            STATE.message = f"{repo_id} depo bilgileri kontrol ediliyor..."

        token_arg = hf_token.strip() if hf_token and hf_token.strip() else None

        # 1) Depo erişim & boyut bilgisi
        try:
            info = model_info(repo_id, files_metadata=True, token=token_arg)
            if getattr(info, "gated", False) and not token_arg:
                raise RuntimeError(
                    f"'{repo_id}' kısıtlı (gated) bir modeldir. Açık erişimli bir model seçin veya Hugging Face token'ınızı isteğe bağlı olarak gönderin."
                )
        except GatedRepoError as exc:
            raise RuntimeError(
                f"'{repo_id}' kısıtlı erişime sahip (gated). Erişim izni olan token gerekli."
            ) from exc
        except RepositoryNotFoundError as exc:
            raise RuntimeError(f"'{repo_id}' modeli Hugging Face üzerinde bulunamadı.") from exc

        expected_bytes = _estimate_repo_weight_bytes(info)

        # 2) Önceki modeli kilidi tutmadan temizle (/api/status donmasın)
        with STATE.lock:
            STATE.progress = 10
            STATE.message = "Önceki model bellekten temizleniyor..."
        free_model_memory()

        # 3) Tokenizer indir
        with STATE.lock:
            STATE.status = "downloading"
            STATE.progress = 15
            STATE.message = f"{repo_id} tokenizer indiriliyor..."

        tok_kwargs: Dict[str, Any] = {"trust_remote_code": trust_remote_code}
        if token_arg:
            tok_kwargs["token"] = token_arg
        tokenizer = AutoTokenizer.from_pretrained(repo_id, **tok_kwargs)
        if tokenizer.pad_token is None and tokenizer.eos_token is not None:
            tokenizer.pad_token = tokenizer.eos_token

        # 4) Cihaz ve kuantizasyon belirleme (T4/GPU'da sığan modellerde FP16, 4-bit'ten 2-4x daha hızlıdır!)
        use_cuda = torch.cuda.is_available()
        chosen_quant = quantization
        if chosen_quant == "auto":
            if use_cuda:
                free_vram_bytes = 0
                try:
                    free_vram_bytes, _ = torch.cuda.mem_get_info(0)
                except Exception:
                    pass
                # Model FP16'da boş VRAM'e rahat sığıyorsa (<= 4-5B gibi) 4-bit yerine çok daha hızlı olan FP16 seç
                fits_fp16_comfortably = (
                    expected_bytes > 0
                    and free_vram_bytes > 0
                    and (expected_bytes * 1.25 + 2_200_000_000) <= free_vram_bytes
                )
                if fits_fp16_comfortably or not HAS_BNB:
                    chosen_quant = "fp16"
                else:
                    chosen_quant = "4bit"
            else:
                chosen_quant = "fp32"

        if not use_cuda and chosen_quant in {"4bit", "8bit", "fp16"}:
            chosen_quant = "fp32"
        if chosen_quant in {"4bit", "8bit"} and not HAS_BNB:
            chosen_quant = "fp16" if use_cuda else "fp32"

        # 5) Gerçek ilerleme takibiyle snapshot_download (20% -> 75%)
        start_bytes = _hf_repo_cache_bytes(repo_id)
        dl_started = time.time()

        def _watch_download() -> None:
            while not dl_stop.wait(0.8):
                cur_bytes = _hf_repo_cache_bytes(repo_id)
                elapsed = max(1, int(time.time() - dl_started))
                delta_bytes = max(0, cur_bytes - start_bytes)
                speed_mbs = (delta_bytes / (1024 * 1024)) / elapsed if elapsed > 0 else 0.0
                cur_gb = cur_bytes / (1024 ** 3)
                if expected_bytes > 0:
                    ratio = min(0.99, cur_bytes / expected_bytes)
                    pct = int(ratio * 100)
                    tot_gb = expected_bytes / (1024 ** 3)
                    prog = 20 + int(ratio * 54)
                    msg = f"{repo_id} indiriliyor: {cur_gb:.2f} / {tot_gb:.2f} GB ({pct}%) · {speed_mbs:.0f} MB/s · {elapsed} sn"
                else:
                    prog = min(72, 20 + elapsed // 2)
                    msg = f"{repo_id} indiriliyor: {cur_gb:.2f} GB · {speed_mbs:.0f} MB/s · {elapsed} sn"
                with STATE.lock:
                    if STATE.is_loading and STATE.status == "downloading":
                        STATE.progress = max(STATE.progress, prog)
                        STATE.message = msg

        with STATE.lock:
            STATE.status = "downloading"
            STATE.progress = 20
            STATE.message = f"{repo_id} ağırlık dosyaları indiriliyor..."

        watcher = threading.Thread(target=_watch_download, daemon=True)
        watcher.start()
        try:
            snap_kwargs: Dict[str, Any] = {
                "ignore_patterns": [
                    "*.gguf",
                    "*.onnx",
                    "*.onnx_data",
                    "*.msgpack",
                    "*.h5",
                    "*.ot",
                    "*.tflite",
                    "original/*",
                ],
                "max_workers": 4,
            }
            if token_arg:
                snap_kwargs["token"] = token_arg
            snapshot_path = snapshot_download(repo_id, **snap_kwargs)
        finally:
            dl_stop.set()
            watcher.join(timeout=1.5)

        # 6) İndirilen yerel dosyaları GPU/CPU belleğine yükle (75% -> 98%)
        load_started = time.time()
        with STATE.lock:
            STATE.status = "loading"
            STATE.progress = 75
            STATE.message = f"{repo_id} ({chosen_quant.upper()}) GPU belleğine yükleniyor..."

        def _watch_load() -> None:
            while not load_stop.wait(1.0):
                elapsed = int(time.time() - load_started)
                prog = min(96, 75 + elapsed)
                with STATE.lock:
                    if STATE.is_loading and STATE.status == "loading":
                        STATE.progress = max(STATE.progress, prog)
                        STATE.message = f"{repo_id} ({chosen_quant.upper()}) belleğe yükleniyor... ({elapsed} sn)"

        load_watcher = threading.Thread(target=_watch_load, daemon=True)
        load_watcher.start()

        dtype_key = _dtype_kwarg_name(AutoModelForCausalLM.from_pretrained)
        load_kwargs: Dict[str, Any] = {
            "trust_remote_code": trust_remote_code,
            "low_cpu_mem_usage": True,
            "local_files_only": True,
        }

        if chosen_quant == "4bit" and HAS_BNB and BitsAndBytesConfig is not None:
            load_kwargs["quantization_config"] = BitsAndBytesConfig(
                load_in_4bit=True,
                bnb_4bit_quant_type="nf4",
                bnb_4bit_use_double_quant=True,
                bnb_4bit_compute_dtype=torch.float16,
            )
            load_kwargs["device_map"] = "auto"
        elif chosen_quant == "8bit" and HAS_BNB and BitsAndBytesConfig is not None:
            load_kwargs["quantization_config"] = BitsAndBytesConfig(load_in_8bit=True)
            load_kwargs["device_map"] = "auto"
        elif chosen_quant == "fp16" and use_cuda:
            load_kwargs[dtype_key] = torch.float16
            load_kwargs["device_map"] = "auto"
        else:
            load_kwargs[dtype_key] = torch.float32

        if use_cuda:
            load_kwargs["attn_implementation"] = "sdpa"
            try:
                torch.backends.cuda.matmul.allow_tf32 = True
            except Exception:
                pass

        try:
            try:
                model = AutoModelForCausalLM.from_pretrained(snapshot_path, **load_kwargs)
            except Exception as load_err:
                if "attn_implementation" in load_kwargs:
                    # Özel mimarilerde sdpa desteklenmezse varsayılan attention ile dene
                    load_kwargs.pop("attn_implementation", None)
                    try:
                        model = AutoModelForCausalLM.from_pretrained(snapshot_path, **load_kwargs)
                    except Exception as quant_err:
                        load_err = quant_err
                    else:
                        load_err = None  # type: ignore[assignment]
                if load_err is not None:
                    if chosen_quant in {"4bit", "8bit"} and use_cuda:
                        with STATE.lock:
                            STATE.message = f"{repo_id}: 4/8-bit uyumsuz, FP16 ile belleğe yükleniyor..."
                        fallback_kwargs: Dict[str, Any] = {
                            "trust_remote_code": trust_remote_code,
                            "low_cpu_mem_usage": True,
                            "local_files_only": True,
                            "device_map": "auto",
                            dtype_key: torch.float16,
                        }
                        model = AutoModelForCausalLM.from_pretrained(snapshot_path, **fallback_kwargs)
                        chosen_quant = "fp16"
                    else:
                        raise load_err
            model.eval()
        finally:
            load_stop.set()
            load_watcher.join(timeout=1.5)

        with STATE.lock:
            STATE.model = model
            STATE.tokenizer = tokenizer
            STATE.model_id = repo_id
            STATE.loading_model = None
            STATE.quantization = chosen_quant
            STATE.device_label = f"cuda ({torch.cuda.get_device_name(0)})" if use_cuda else "cpu"
            STATE.status = "ready"
            STATE.progress = 100
            STATE.message = f"{repo_id} ({chosen_quant.upper()}) kullanıma hazır."
            STATE.error = None
            STATE.loaded_at = time.time()
            STATE.is_loading = False

    except torch.cuda.OutOfMemoryError:
        dl_stop.set()
        load_stop.set()
        free_model_memory()
        with STATE.lock:
            STATE.status = "error"
            STATE.progress = 0
            STATE.is_loading = False
            STATE.loading_model = None
            STATE.error = (
                "GPU belleği (VRAM) bu model için yetersiz kaldı. "
                "4bit kuantizasyon kullanın veya daha küçük bir model (ör. 1.5B–3B–7B) seçin."
            )
            STATE.message = STATE.error
    except Exception as exc:
        dl_stop.set()
        load_stop.set()
        free_model_memory()
        err_text = str(exc)
        traceback.print_exc()
        with STATE.lock:
            STATE.status = "error"
            STATE.progress = 0
            STATE.is_loading = False
            STATE.loading_model = None
            STATE.error = f"Model yüklenemedi: {err_text[:400]}"
            STATE.message = STATE.error


# ---------------------------------------------------------------------------
# FastAPI Şemaları
# ---------------------------------------------------------------------------
class LoadModelRequest(BaseModel):
    model_id: str = Field(..., min_length=3, max_length=200, description="Hugging Face repo kimliği")
    quantization: str = Field(default="auto", description="auto | 4bit | 8bit | fp16 | fp32")
    trust_remote_code: bool = Field(default=False)
    hf_token: Optional[str] = Field(default=None, description="Yalnızca gated modeller için isteğe bağlı")


class ChatMessage(BaseModel):
    role: str = Field(..., pattern="^(system|user|assistant)$")
    content: str = Field(..., max_length=60000)


class ChatRequest(BaseModel):
    messages: List[ChatMessage] = Field(..., min_length=1, max_length=100)
    system_prompt: Optional[str] = Field(default=None, max_length=8000)
    model: Optional[str] = Field(default=None)
    temperature: float = Field(default=0.7, ge=0.0, le=2.0)
    top_p: float = Field(default=0.9, ge=0.01, le=1.0)
    repetition_penalty: float = Field(default=1.05, ge=1.0, le=1.5)
    max_tokens: Optional[int] = Field(default=None, ge=0, le=131072)
    enable_thinking: bool = Field(default=False)
    response_language: str = Field(default="tr")
    stream: bool = Field(default=True)


# ---------------------------------------------------------------------------
# FastAPI Uygulaması
# ---------------------------------------------------------------------------
app = FastAPI(title="TG AI Colab GPU Server", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Requested-With"],
)

TURKISH_RULE = (
    "ÖNEMLİ KURAL: Yalnızca doğal ve akıcı Türkçe yanıt ver. "
    "İngilizce açıklama, iç monolog veya 'Here's a thinking process' gibi düşünme adımları yazma; "
    "doğrudan kullanıcıya yönelik net Türkçe cevabı ver."
)


def _strip_thinking_text(raw: str) -> str:
    cleaned = re.sub(r"<(?:think|thought|reasoning)>[\s\S]*?</(?:think|thought|reasoning)>", "", raw, flags=re.I)
    cleaned = re.sub(r"<(?:think|thought|reasoning)>[\s\S]*$", "", cleaned, flags=re.I)
    return cleaned.strip()


def _resolve_max_new_tokens(model: Any, tokenizer: Any, input_len: int, requested: Optional[int]) -> int:
    """None veya 0 geldiğinde modelin kendi bağlam penceresi kadar (EOS'a kadar) sınırsız üret."""
    if requested is not None and requested > 0:
        return int(requested)

    ctx_candidates: List[int] = []
    cfg = getattr(model, "config", None)
    if cfg is not None:
        for attr in ("max_position_embeddings", "max_seq_len", "n_positions", "seq_length"):
            val = getattr(cfg, attr, None)
            if isinstance(val, int) and 512 <= val <= 262144:
                ctx_candidates.append(val)
    tok_max = getattr(tokenizer, "model_max_length", None)
    if isinstance(tok_max, int) and 512 <= tok_max <= 262144:
        ctx_candidates.append(tok_max)

    ctx_limit = min(ctx_candidates) if ctx_candidates else 32768
    remaining = ctx_limit - max(0, int(input_len))
    return max(256, min(remaining, 131072))


def _format_prompt(tokenizer: Any, messages: List[Dict[str, str]], enable_thinking: bool = False) -> str:
    rendered: Optional[str] = None
    if getattr(tokenizer, "chat_template", None):
        if not enable_thinking:
            try:
                rendered = str(
                    tokenizer.apply_chat_template(
                        messages,
                        tokenize=False,
                        add_generation_prompt=True,
                        enable_thinking=False,
                    )
                )
            except Exception:
                rendered = None
        if rendered is None:
            try:
                rendered = str(
                    tokenizer.apply_chat_template(
                        messages,
                        tokenize=False,
                        add_generation_prompt=True,
                    )
                )
            except Exception:
                rendered = None
    if rendered is not None:
        if not enable_thinking and re.search(r"<think>\s*$", rendered, flags=re.I):
            rendered = rendered.rstrip() + "</think>\n\n"
        return rendered
    parts: List[str] = []
    for m in messages:
        role = m["role"]
        label = "Sistem" if role == "system" else "Kullanıcı" if role == "user" else "Asistan"
        parts.append(f"### {label}:\n{m['content'].strip()}")
    parts.append("### Asistan:\n")
    return "\n\n".join(parts)


@app.get("/")
def root() -> Dict[str, Any]:
    return {
        "service": "TG AI Colab GPU Server",
        "ok": True,
        "auth_required": True,
        "endpoints": [
            "/health",
            "/api/status",
            "/api/load",
            "/api/unload",
            "/api/stop",
            "/api/chat",
            "/v1/models",
            "/v1/chat/completions",
        ],
    }


@app.get("/health", dependencies=[Depends(verify_api_key)])
def health() -> Dict[str, Any]:
    return {"ok": True, "service": "tg-ai-colab", **build_status_payload()}


@app.get("/api/status", dependencies=[Depends(verify_api_key)])
def api_status() -> Dict[str, Any]:
    return build_status_payload()


@app.get("/v1/models", dependencies=[Depends(verify_api_key)])
def list_models() -> Dict[str, Any]:
    data = []
    with STATE.lock:
        if STATE.model_id:
            data.append(
                {
                    "id": STATE.model_id,
                    "object": "model",
                    "owned_by": "tg-ai-colab",
                    "quantization": STATE.quantization,
                    "device": STATE.device_label,
                }
            )
    return {"object": "list", "data": data}


@app.post("/api/load", dependencies=[Depends(verify_api_key)])
def api_load(req: LoadModelRequest) -> JSONResponse:
    repo_id = validate_repo_id(req.model_id)
    quant = req.quantization.strip().lower()
    if quant not in ALLOWED_QUANT:
        raise HTTPException(status_code=400, detail=f"Geçersiz kuantizasyon: {quant}")

    with STATE.lock:
        if STATE.is_loading:
            raise HTTPException(
                status_code=409,
                detail=f"Başka bir model zaten yükleniyor: {STATE.message}",
            )
        if STATE.is_generating:
            raise HTTPException(
                status_code=409,
                detail="Aktif üretim devam ediyor. Önce üretimi durdurun.",
            )
        STATE.is_loading = True
        STATE.loading_model = repo_id
        STATE.status = "downloading"
        STATE.progress = 2
        STATE.error = None
        STATE.message = f"{repo_id} yükleme kuyruğuna alındı..."

    worker = threading.Thread(
        target=_load_model_worker,
        args=(repo_id, quant, req.trust_remote_code, req.hf_token),
        daemon=True,
    )
    worker.start()
    return JSONResponse(status_code=202, content={"started": True, **build_status_payload()})


@app.post("/api/unload", dependencies=[Depends(verify_api_key)])
def api_unload() -> Dict[str, Any]:
    with STATE.lock:
        if STATE.is_generating:
            STATE.stop_event.set()
        if STATE.is_loading:
            raise HTTPException(status_code=409, detail="Model yüklemesi sürerken bellek boşaltılamaz.")
        free_model_memory()
        STATE.status = "idle"
        STATE.progress = 0
        STATE.error = None
        STATE.message = "Model bellekten boşaltıldı."
    return {"ok": True, **build_status_payload()}


@app.post("/api/stop", dependencies=[Depends(verify_api_key)])
def api_stop() -> Dict[str, Any]:
    STATE.stop_event.set()
    return {"ok": True, "message": "Üretim durdurma sinyali gönderildi."}


def _prepare_messages(req: ChatRequest) -> List[Dict[str, str]]:
    msgs: List[Dict[str, str]] = []
    sys_parts: List[str] = []
    if req.system_prompt and req.system_prompt.strip():
        sys_parts.append(req.system_prompt.strip())
    else:
        for m in req.messages:
            if m.role == "system" and m.content.strip():
                sys_parts.append(m.content.strip())
                break
    if (req.response_language or "tr").lower() == "tr":
        joined_low = " ".join(sys_parts).lower()
        if "here's a thinking process" not in joined_low and "yalnızca" not in joined_low:
            sys_parts.append(TURKISH_RULE)
    if sys_parts:
        msgs.append({"role": "system", "content": "\n\n".join(sys_parts)})
    for m in req.messages:
        if m.role == "system":
            continue
        msgs.append({"role": m.role, "content": m.content})
    return msgs


def _run_generation_stream(req: ChatRequest, openai_format: bool) -> StreamingResponse:
    with STATE.lock:
        if STATE.model is None or STATE.tokenizer is None:
            raise HTTPException(
                status_code=400,
                detail="Colab sunucusunda yüklü model yok. Önce /api/load ile bir model yükleyin.",
            )
        if STATE.is_loading:
            raise HTTPException(status_code=409, detail="Model hâlâ yükleniyor, lütfen bekleyin.")
        if STATE.is_generating:
            raise HTTPException(status_code=409, detail="Başka bir yanıt üretiliyor, lütfen bekleyin.")
        model = STATE.model
        tokenizer = STATE.tokenizer
        active_model_id = STATE.model_id or "colab-model"
        device_label = STATE.device_label
        STATE.is_generating = True
        STATE.status = "generating"
        STATE.stop_event.clear()

    messages = _prepare_messages(req)
    prompt_text = _format_prompt(tokenizer, messages, enable_thinking=req.enable_thinking)
    inputs = tokenizer(prompt_text, return_tensors="pt")
    target_device = next(model.parameters()).device
    inputs = {k: v.to(target_device) for k, v in inputs.items()}
    input_len = int(inputs["input_ids"].shape[1])
    effective_max_new_tokens = _resolve_max_new_tokens(model, tokenizer, input_len, req.max_tokens)

    streamer = TextIteratorStreamer(tokenizer, skip_prompt=True, skip_special_tokens=True)
    do_sample = req.temperature > 0.01
    gen_kwargs: Dict[str, Any] = {
        **inputs,
        "streamer": streamer,
        "max_new_tokens": effective_max_new_tokens,
        "do_sample": do_sample,
        "use_cache": True,
        "repetition_penalty": req.repetition_penalty,
        "pad_token_id": tokenizer.pad_token_id or tokenizer.eos_token_id,
        "stopping_criteria": StoppingCriteriaList([EventStopCriteria(STATE.stop_event)]),
    }
    if do_sample:
        gen_kwargs["temperature"] = req.temperature
        gen_kwargs["top_p"] = req.top_p

    gen_error: List[str] = []
    started = time.time()

    def _generate_bg() -> None:
        try:
            with torch.inference_mode():
                model.generate(**gen_kwargs)
        except Exception as exc:
            gen_error.append(str(exc))
        finally:
            try:
                streamer.end()
            except Exception:
                pass

    thread = threading.Thread(target=_generate_bg, daemon=True)
    thread.start()

    def _sse_iter():
        emitted_chars = 0
        try:
            for piece in streamer:
                if not piece:
                    continue
                emitted_chars += len(piece)
                if openai_format:
                    payload = {
                        "id": f"chatcmpl-{int(started * 1000)}",
                        "object": "chat.completion.chunk",
                        "model": active_model_id,
                        "choices": [{"index": 0, "delta": {"content": piece}, "finish_reason": None}],
                    }
                    yield f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
                else:
                    yield f"event: delta\ndata: {json.dumps({'text': piece}, ensure_ascii=False)}\n\n"

            thread.join(timeout=5.0)
            latency_ms = round((time.time() - started) * 1000)
            with STATE.lock:
                STATE.last_latency_ms = latency_ms

            if gen_error:
                err_msg = f"Üretim hatası: {gen_error[0][:300]}"
                if openai_format:
                    yield f"data: {json.dumps({'error': {'message': err_msg}}, ensure_ascii=False)}\n\n"
                else:
                    yield f"event: error\ndata: {json.dumps({'message': err_msg}, ensure_ascii=False)}\n\n"
            else:
                if openai_format:
                    done_payload = {
                        "id": f"chatcmpl-{int(started * 1000)}",
                        "object": "chat.completion.chunk",
                        "model": active_model_id,
                        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                    }
                    yield f"data: {json.dumps(done_payload, ensure_ascii=False)}\n\n"
                    yield "data: [DONE]\n\n"
                else:
                    yield (
                        "event: done\ndata: "
                        + json.dumps(
                            {
                                "model_id": active_model_id,
                                "device": device_label,
                                "latency_ms": latency_ms,
                                "chars": emitted_chars,
                                "stopped": STATE.stop_event.is_set(),
                            },
                            ensure_ascii=False,
                        )
                        + "\n\n"
                    )
        finally:
            with STATE.lock:
                STATE.is_generating = False
                if STATE.model is not None and not STATE.is_loading:
                    STATE.status = "ready"
                    STATE.message = f"{STATE.model_id} kullanıma hazır."

    return StreamingResponse(
        _sse_iter(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )


def _run_generation_sync(req: ChatRequest, openai_format: bool) -> JSONResponse:
    with STATE.lock:
        if STATE.model is None or STATE.tokenizer is None:
            raise HTTPException(status_code=400, detail="Colab sunucusunda yüklü model yok.")
        if STATE.is_loading or STATE.is_generating:
            raise HTTPException(status_code=409, detail="Sunucu şu anda meşgul.")
        model = STATE.model
        tokenizer = STATE.tokenizer
        active_model_id = STATE.model_id or "colab-model"
        device_label = STATE.device_label
        STATE.is_generating = True
        STATE.status = "generating"
        STATE.stop_event.clear()

    started = time.time()
    try:
        messages = _prepare_messages(req)
        prompt_text = _format_prompt(tokenizer, messages, enable_thinking=req.enable_thinking)
        inputs = tokenizer(prompt_text, return_tensors="pt")
        target_device = next(model.parameters()).device
        inputs = {k: v.to(target_device) for k, v in inputs.items()}
        input_len = int(inputs["input_ids"].shape[1])
        effective_max_new_tokens = _resolve_max_new_tokens(model, tokenizer, input_len, req.max_tokens)

        do_sample = req.temperature > 0.01
        gen_kwargs: Dict[str, Any] = {
            **inputs,
            "max_new_tokens": effective_max_new_tokens,
            "do_sample": do_sample,
            "use_cache": True,
            "repetition_penalty": req.repetition_penalty,
            "pad_token_id": tokenizer.pad_token_id or tokenizer.eos_token_id,
            "stopping_criteria": StoppingCriteriaList([EventStopCriteria(STATE.stop_event)]),
        }
        if do_sample:
            gen_kwargs["temperature"] = req.temperature
            gen_kwargs["top_p"] = req.top_p

        with torch.inference_mode():
            out_ids = model.generate(**gen_kwargs)
        new_tokens = out_ids[0][input_len:]
        text = tokenizer.decode(new_tokens, skip_special_tokens=True)
        if not req.enable_thinking:
            text = _strip_thinking_text(text)
        latency_ms = round((time.time() - started) * 1000)
        with STATE.lock:
            STATE.last_latency_ms = latency_ms

        if openai_format:
            return JSONResponse(
                {
                    "id": f"chatcmpl-{int(started * 1000)}",
                    "object": "chat.completion",
                    "model": active_model_id,
                    "choices": [
                        {"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}
                    ],
                }
            )
        return JSONResponse(
            {
                "text": text,
                "model_id": active_model_id,
                "device": device_label,
                "latency_ms": latency_ms,
                "tokens_generated": int(new_tokens.shape[0]),
            }
        )
    finally:
        with STATE.lock:
            STATE.is_generating = False
            if STATE.model is not None and not STATE.is_loading:
                STATE.status = "ready"


@app.post("/api/chat", dependencies=[Depends(verify_api_key)])
def api_chat(req: ChatRequest):
    return _run_generation_stream(req, openai_format=False) if req.stream else _run_generation_sync(req, openai_format=False)


@app.post("/v1/chat/completions", dependencies=[Depends(verify_api_key)])
def openai_chat(req: ChatRequest):
    return _run_generation_stream(req, openai_format=True) if req.stream else _run_generation_sync(req, openai_format=True)


# ---------------------------------------------------------------------------
# Başlatma ve Cloudflare Tunnel Yardımcıları
# ---------------------------------------------------------------------------
def find_free_port(preferred: int = 8000) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        if s.connect_ex(("127.0.0.1", preferred)) != 0:
            return preferred
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def ensure_cloudflared(binary_path: str = "/usr/local/bin/cloudflared") -> str:
    if Path(binary_path).exists() and os.access(binary_path, os.X_OK):
        return binary_path
    import urllib.request

    url = "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64"
    print("Cloudflare Tunnel (cloudflared) indiriliyor...")
    urllib.request.urlretrieve(url, binary_path)
    os.chmod(binary_path, 0o755)
    return binary_path


def start_cloudflared_tunnel(port: int, timeout_sec: int = 45) -> tuple[subprocess.Popen[str], str]:
    bin_path = ensure_cloudflared()
    proc = subprocess.Popen(
        [bin_path, "tunnel", "--url", f"http://127.0.0.1:{port}", "--no-autoupdate"],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    pattern = re.compile(r"https://[a-zA-Z0-9-]+\.trycloudflare\.com")
    public_url: Optional[str] = None
    deadline = time.time() + timeout_sec
    collected: List[str] = []

    assert proc.stdout is not None
    while time.time() < deadline:
        line = proc.stdout.readline()
        if not line:
            if proc.poll() is not None:
                break
            time.sleep(0.1)
            continue
        collected.append(line.strip())
        match = pattern.search(line)
        if match:
            public_url = match.group(0)
            break

    if not public_url:
        proc.terminate()
        tail = "\n".join(collected[-10:])
        raise RuntimeError(f"Cloudflare Tunnel URL alınamadı. Çıktı:\n{tail}")

    # Arka planda stdout tamponunun dolmasını önle
    def _drain() -> None:
        if proc.stdout:
            for _ in proc.stdout:
                pass

    threading.Thread(target=_drain, daemon=True).start()
    return proc, public_url


def start_server_and_tunnel(port: Optional[int] = None) -> Dict[str, Any]:
    listen_port = find_free_port(port or DEFAULT_PORT)
    config = uvicorn.Config(app, host="127.0.0.1", port=listen_port, log_level="warning")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()

    # Sunucunun dinlemeye başlamasını bekle
    for _ in range(50):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", listen_port)) == 0:
                break
        time.sleep(0.1)

    tunnel_proc, public_url = start_cloudflared_tunnel(listen_port)
    return {
        "server": server,
        "thread": thread,
        "tunnel_proc": tunnel_proc,
        "port": listen_port,
        "public_url": public_url,
        "api_key": API_KEY,
    }


if __name__ == "__main__":
    info = start_server_and_tunnel()
    hw = get_system_metrics()
    print("=" * 64)
    print("TG AI GOOGLE COLAB SUNUCUSU ÇALIŞIYOR")
    print("=" * 64)
    print(f"Cihaz     : {hw['gpu_name'] or 'CPU'} (VRAM: {hw['vram_total_mb']} MB | RAM: {hw['ram_total_mb']} MB)")
    print(f"4-bit BNB : {'Hazır' if hw['bitsandbytes_available'] else 'Yok (FP16/FP32 kullanılacak)'}")
    print(f"Public URL: {info['public_url']}")
    print(f"API Key   : {info['api_key']}")
    print("=" * 64)
    print("Durdurmak için Ctrl+C tuşlarına basın.")
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        info["server"].should_exit = True
        info["tunnel_proc"].terminate()
