import json
import logging
import os
import re
import threading
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal, Optional

from dotenv import load_dotenv
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from rag import RAGEngine
from team_chat.router import create_team_chat_router

load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("sartname-ai")

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
STATIC_DIR = BASE_DIR / "static"
CACHE_DIR = DATA_DIR / ".cache"
KNOWLEDGE_FILE = DATA_DIR / "team_knowledge.json"
_knowledge_lock = threading.Lock()

DATA_DIR.mkdir(parents=True, exist_ok=True)
STATIC_DIR.mkdir(parents=True, exist_ok=True)

DEFAULT_PDF_FILENAME = "2026_SAVASAN_İHA_YARISMA_SARTNAMESİ_TR_v1.4_Q373N.pdf"

rag_engine = RAGEngine(cache_dir=CACHE_DIR)
team_router, team_db, _team_ws = create_team_chat_router(data_dir=DATA_DIR)


def find_initial_pdf() -> Optional[Path]:
    env_pdf = os.getenv("DEFAULT_PDF_PATH", "").strip()
    if env_pdf:
        candidate = (BASE_DIR / env_pdf) if not Path(env_pdf).is_absolute() else Path(env_pdf)
        if candidate.exists() and candidate.suffix.lower() == ".pdf":
            return candidate

    preferred = DATA_DIR / DEFAULT_PDF_FILENAME
    if preferred.exists():
        return preferred

    pdfs = sorted(DATA_DIR.glob("*.pdf"), key=lambda p: p.stat().st_mtime, reverse=True)
    return pdfs[0] if pdfs else None


def migrate_legacy_knowledge_json() -> None:
    """One-time migration if legacy data/team_knowledge.json exists and SQLite table is empty."""
    if not KNOWLEDGE_FILE.exists():
        return
    if team_db.list_knowledge():
        return
    try:
        raw = json.loads(KNOWLEDGE_FILE.read_text(encoding="utf-8"))
        if isinstance(raw, list):
            for entry in raw:
                if isinstance(entry, dict) and entry.get("author") and entry.get("content"):
                    team_db.add_knowledge(
                        item_id=str(entry.get("id") or uuid.uuid4()),
                        author=str(entry["author"]).strip()[:60],
                        content=str(entry["content"]).strip()[:2000],
                        created_at=str(entry.get("created_at") or ""),
                    )
    except Exception as exc:
        logger.warning("Legacy team_knowledge.json aktarılamadı: %s", exc)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    migrate_legacy_knowledge_json()
    knowledge_items = team_db.list_knowledge()
    rag_engine.set_team_knowledge(knowledge_items)
    db_kind = "PostgreSQL" if team_db.is_postgres else "SQLite"
    logger.info("Takım hafızası (%s) yüklendi: %d kayıt.", db_kind, len(knowledge_items))
    initial_pdf = find_initial_pdf()
    if initial_pdf:
        try:
            status = rag_engine.load_pdf(initial_pdf)
            logger.info(
                "Varsayılan şartname indekslendi: %s (%d sayfa, %d parça, embedding=%s)",
                status["pdf_name"],
                status["total_pages"],
                status["chunk_count"],
                status["embeddings_ready"],
            )
        except Exception as exc:
            logger.error("Varsayılan PDF yüklenemedi (%s): %s", initial_pdf.name, exc)
    else:
        logger.info("data/ klasöründe PDF bulunamadı. Arayüzden PDF yüklenebilir.")
    yield


app = FastAPI(
    title="AVES",
    version="2.0.0",
    lifespan=lifespan,
)

_raw_origins = os.getenv("AVES_ALLOWED_ORIGINS", "").strip()
_render_url = os.getenv("RENDER_EXTERNAL_URL", "").strip().rstrip("/")
_allowed_origins = [o.strip() for o in _raw_origins.split(",") if o.strip()] if _raw_origins else [
    "http://localhost:8000",
    "http://127.0.0.1:8000",
]
if _render_url and _render_url not in _allowed_origins:
    _allowed_origins.append(_render_url)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)

app.include_router(team_router)


class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=4000)
    history: list[ChatTurn] = Field(default_factory=list)


class KnowledgeCreateRequest(BaseModel):
    author: str = Field(..., min_length=1, max_length=60)
    content: str = Field(..., min_length=1, max_length=2000)


class HighScoreRequest(BaseModel):
    username: str = Field(default="AVES Pilot", max_length=40)
    score: int = Field(..., ge=0, le=1_000_000)
    lock_ons: int = Field(default=0, ge=0, le=10_000)


class TeachRequest(BaseModel):
    action: Literal["start", "next", "evaluate"] = "start"
    topic_index: int = Field(default=0, ge=0)
    user_answer: Optional[str] = Field(default=None, max_length=2000)
    last_question: Optional[str] = Field(default=None, max_length=4000)


def _sanitize_filename(filename: str) -> str:
    base = Path(filename).name
    safe = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", base).strip()
    if not safe.lower().endswith(".pdf"):
        safe += ".pdf"
    return safe or "sartname.pdf"


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/api/status")
async def get_status():
    return rag_engine.get_status()


@app.get("/api/page/{page_num}")
async def get_page(page_num: int):
    try:
        return rag_engine.get_page_text(page_num)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/upload")
async def upload_pdf(file: UploadFile = File(...)):
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Lütfen yalnızca .pdf uzantılı bir dosya yükleyin.")

    safe_name = _sanitize_filename(file.filename)
    target_path = DATA_DIR / safe_name

    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Yüklenen dosya boş.")
    if len(content) > 50 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="PDF boyutu en fazla 50 MB olabilir.")

    target_path.write_bytes(content)

    try:
        status = rag_engine.load_pdf(target_path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("PDF işlenirken hata oluştu")
        raise HTTPException(status_code=500, detail=f"PDF işlenirken hata oluştu: {exc}") from exc

    return {
        "message": f"'{status['pdf_name']}' başarıyla yüklendi ve {status['total_pages']} sayfa indekslendi.",
        "status": status,
    }


@app.get("/api/knowledge")
async def list_knowledge():
    items = team_db.list_knowledge()
    rag_engine.set_team_knowledge(items)
    return {"items": items, "count": len(items)}


@app.post("/api/knowledge")
async def create_knowledge(req: KnowledgeCreateRequest):
    author = req.author.strip()
    content = req.content.strip()
    if not author:
        raise HTTPException(status_code=400, detail="Lütfen adınızı girin.")
    if not content:
        raise HTTPException(status_code=400, detail="Lütfen öğretilecek bilgiyi girin.")

    entry = team_db.add_knowledge(
        item_id=str(uuid.uuid4()),
        author=author,
        content=content,
    )
    items = team_db.list_knowledge()
    rag_engine.set_team_knowledge(items)
    return {"item": entry, "count": len(items)}


@app.delete("/api/knowledge/{item_id}")
async def delete_knowledge(item_id: str):
    deleted = team_db.delete_knowledge(item_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Kayıt bulunamadı.")
    items = team_db.list_knowledge()
    rag_engine.set_team_knowledge(items)
    return {"deleted": True, "id": item_id, "count": len(items)}


@app.get("/api/game/highscore")
async def get_game_highscore():
    return team_db.get_top_highscore()


@app.post("/api/game/highscore")
async def post_game_highscore(req: HighScoreRequest):
    return team_db.submit_highscore(
        username=req.username,
        score=req.score,
        lock_ons=req.lock_ons,
    )


@app.post("/api/chat")
async def chat(req: ChatRequest):
    try:
        rag_engine.set_team_knowledge(team_db.list_knowledge())
        history_dicts = [t.model_dump() for t in req.history]
        return rag_engine.answer_question(req.message.strip(), history=history_dicts)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Chat endpoint hatası")
        raise HTTPException(status_code=500, detail=f"Cevap üretilirken hata oluştu: {exc}") from exc


@app.post("/api/summary")
async def summary():
    try:
        rag_engine.set_team_knowledge(team_db.list_knowledge())
        return rag_engine.generate_summary()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Summary endpoint hatası")
        raise HTTPException(status_code=500, detail=f"Özet üretilirken hata oluştu: {exc}") from exc


@app.post("/api/teach")
async def teach(req: TeachRequest):
    try:
        rag_engine.set_team_knowledge(team_db.list_knowledge())
        return rag_engine.teach(
            action=req.action,
            topic_index=req.topic_index,
            user_answer=req.user_answer,
            last_question=req.last_question,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Teach endpoint hatası")
        raise HTTPException(status_code=500, detail=f"Öğretme modu hatası: {exc}") from exc


# PWA root-scope files
@app.get("/manifest.json")
async def manifest():
    return FileResponse(STATIC_DIR / "manifest.json", media_type="application/manifest+json")


@app.get("/sw.js")
async def service_worker():
    return FileResponse(
        STATIC_DIR / "sw.js",
        media_type="application/javascript",
        headers={"Service-Worker-Allowed": "/", "Cache-Control": "no-cache"},
    )


@app.get("/")
async def index():
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", "8000"))
    uvicorn.run("main:app", host="0.0.0.0", port=port)
