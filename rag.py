import hashlib
import logging
import math
import os
import random
import re
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

import pymupdf as fitz
import numpy as np
from google import genai
from google.genai import types

logger = logging.getLogger(__name__)

OFF_TOPIC_TOKEN = "[[OFF_TOPIC]]"

OFF_TOPIC_RESPONSES: list[str] = [
    "Bu konu TEKNOFEST 2027 Savaşan İHA şartnamesi ve AVES ekip notları kapsamında değil. Yarışma kuralları, puanlama, teknik gereksinimler veya takvim hakkında sorabilirsin.",
    "Sorduğun bilgi şartnamede veya öğretilen ekip kurallarında yer almıyor. Şartname odaklı bir soruyla devam edelim.",
    "Burada aradığın şey yok; yalnızca Savaşan İHA şartnamesi ve ekibin kaydettiği teknik notlar üzerine yanıt verebiliyorum.",
    "Bu konu benim uçuş sahamın biraz dışında kalıyor. Şartname, ceza puanları veya görev kuralları hakkında ne merak ediyorsan sorabilirsin.",
    "Bunu bilmeyi isterdim ama benim radarım sadece TEKNOFEST 2027 Savaşan İHA şartnamesini ve AVES ekip notlarını tarıyor.",
    "Bu soruya cevap veremiyorum, görev tanımım sadece Savaşan İHA şartnamesi. İstersen kilitlenme, kamikaze ya da ağırlık limitlerine bakalım.",
    "Şartnamede bununla ilgili bir madde yok, beni de boşuna yormayalım. Yarışma kurallarıyla ilgili bir şey sorarsan anında buradayım.",
    "Burada aradığın cevap yok gibi görünüyor; ama İHA teknik kontrolleri, puanlama veya ekip notları konusunda yardımcı olabilirim.",
    "Güzel soru ama benim hafızam yalnızca 2027 Savaşan İHA şartnamesiyle sınırlı. Yarışma tarafında ne lazım?",
    "Bu konu şartnameyle alakalı değil. Uçuş kuralları, takvim veya ekibin eklediği saha notları hakkında sorabilirsin.",
    "Bu soru görev kapsamımın dışında kalıyor. TEKNOFEST 2027 Savaşan İHA kuralları, raporlar veya takım notları için buradayım.",
    "Bu konuda elimde veri yok; odak noktam yalnızca Savaşan İHA şartnamesi ve AVES ekip hafızası.",
]

CHAT_SYSTEM_PROMPT = (
    "Sen AVES İHA Takımı'nın resmi TEKNOFEST 2027 Savaşan İHA Şartname ve Ekip Hafızası Asistanısın. "
    "Tüm yanıtlarını Türkçe, net, profesyonel ve maddeli olarak ver.\n"
    "ZORUNLU KURALLAR:\n"
    "1. ÖNCE EKİP HAFIZASINI VE RESMİ ŞARTNAMEYİ KONTROL ET: Bir sorunun kapsam dışı olduğuna karar vermeden önce "
    "HER ZAMAN HEM '=== EKİP HAFIZASI (AI'ya Öğretilen Saha Notları ve Güncel Kurallar) ===' bölümünü "
    "HEM de '=== [RESMİ 2027 SAVAŞAN İHA ŞARTNAMESİ] ===' bölümünü kontrol et. "
    "Bir takım üyesi konuyla ilgili bir kural, not veya saha tecrübesi öğrettiyse bunu geçerli ve yüksek öncelikli ekip bilgisi olarak kabul et.\n"
    "2. KAPSAM DIŞI SORULAR (OFF-TOPIC): Kullanıcının sorusu HEM resmi şartnameyle HEM de EKİP HAFIZASI kayıtlarıyla "
    "tamamen alakasızsa (örneğin yemek tarifi, hava durumu, spor maçı, günlük sohbet, genel kültür vb.) "
    "başka hiçbir açıklama yazmadan SADECE şu tek etiketi döndür: [[OFF_TOPIC]]\n"
    "3. AÇIK KAYNAK VE YAZAR ATFI:\n"
    "   - Resmi şartnameden gelen her kritik bilginin yanına mutlaka [Sayfa X] formatında kaynak ekle.\n"
    "   - EKİP HAFIZASI'ndan kullanılan her bilgide öğreten takım üyesinin adını mutlaka açıkça belirt ve "
    "[Ekip Notu — İsim] formatını kullan (örnek: [Ekip Notu — Ceren]).\n"
    "4. ÇELİŞKİ VE GÜNCELLEME YÖNETİMİ: Bir ekip notu resmi PDF'te olmayan bir saha kuralı ekliyorsa veya mail grubu "
    "güncellemesiyle PDF'i güncelliyorsa, varsa resmi şartname maddesini [Sayfa X] ile, ekip notunu ise mutlaka "
    "[Ekip Notu — İsim] ile birlikte açıkça belirt.\n"
    "5. DOĞRUDAN HAFIZA SORGULARI: Kullanıcı 'Ekip neler öğretti?', '[İsim] ne ekledi?', 'Saha notlarında ne var?' "
    "gibi sorular sorarsa, EKİP HAFIZASI bölümündeki ilgili kayıtları öğreten kişi adlarıyla birlikte listele.\n"
    "6. İki kaynakta da bulunmayan bilgiyi asla uydurma.\n"
    "7. EMOJİSİZ MÜHENDİSLİK DİLİ: Asla emoji kullanma. Yanıtların tamamen profesyonel, sade, mühendislik diline uygun ve emojisiz olsun."
)

TEACH_TOPICS: list[dict[str, str]] = [
    {
        "title": "Yarışma Genel Yapısı ve Takvim",
        "query": "yarışma takvimi tarihler başvuru rapor teslim tarihleri KTR ÖTR uçuş kanıt videosu genel yapı",
    },
    {
        "title": "İHA Fiziksel ve Teknik Sınırları",
        "query": "ağırlık boyutu kanat açıklığı batarya motor sabit kanat döner kanat fiziksel teknik sınırlar kısıtlar",
    },
    {
        "title": "Savaşan İHA (Kilitlenme) Görevi",
        "query": "savaşan iha kilitlenme görevi hedef takip otonom kilitlenme süresi kamera görüntü işleme kuralları",
    },
    {
        "title": "Kamikaze (QR Kod) Görevi",
        "query": "kamikaze görevi QR kod okuma dalış irtifa yer hedefi okuma kuralları",
    },
    {
        "title": "Puanlama Sistemi ve Çarpanlar",
        "query": "puanlama sistemi kilitlenme puanı kamikaze puanı rapor puanı ağırlık katsayıları sıralama",
    },
    {
        "title": "Cezalar, Güvenlik ve Diskalifiye Kuralları",
        "query": "ceza puanı ihlal yasaklı bölge hava sahası güvenlik pilot müdahalesi diskalifiye kuralları",
    },
]

_TR_LOWER_MAP = str.maketrans({"İ": "i", "I": "ı", "Ş": "ş", "Ğ": "ğ", "Ü": "ü", "Ö": "ö", "Ç": "ç"})
_WORD_RE = re.compile(r"[a-zçğıöşü0-9]+")
_PAGE_CITE_RE = re.compile(r"\[Sayfa\s+(\d+)(?:\s*[-–,]\s*\d+)*\]", re.IGNORECASE)


def normalize_tr(text: str) -> str:
    return text.translate(_TR_LOWER_MAP).lower()


def tokenize_tr(text: str) -> list[str]:
    return [tok for tok in _WORD_RE.findall(normalize_tr(text)) if len(tok) > 1]


@dataclass
class Chunk:
    page: int
    chunk_index: int
    text: str
    tokens: list[str]


class RAGEngine:
    """Lightweight PDF RAG engine using PyMuPDF, Gemini embeddings + NumPy cosine similarity, and hybrid keyword search."""

    def __init__(self, cache_dir: Path, model_name: str = "gemini-3.5-flash-lite") -> None:
        self.cache_dir = cache_dir
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.model_name = model_name
        self.embedding_models = ["text-embedding-004", "gemini-embedding-001"]
        self.active_embedding_model: Optional[str] = None

        self.pdf_path: Optional[Path] = None
        self.pdf_name: Optional[str] = None
        self.total_pages: int = 0
        self.pages: dict[int, str] = {}
        self.chunks: list[Chunk] = []
        self.embeddings: Optional[np.ndarray] = None
        self.idf: dict[str, float] = {}
        self.team_knowledge: list[dict[str, Any]] = []
        self._last_off_topic_idx: Optional[int] = None

        self._client: Optional[genai.Client] = None
        self._init_client()

    def _pick_off_topic_response(self) -> str:
        indices = list(range(len(OFF_TOPIC_RESPONSES)))
        if self._last_off_topic_idx is not None and len(indices) > 1:
            indices.remove(self._last_off_topic_idx)
        chosen_idx = random.choice(indices)
        self._last_off_topic_idx = chosen_idx
        return OFF_TOPIC_RESPONSES[chosen_idx]

    def set_team_knowledge(self, items: list[dict[str, Any]]) -> None:
        """Immediately updates the in-memory Team Knowledge Base used in AI prompts."""
        self.team_knowledge = list(items or [])

    @staticmethod
    def _format_tr_date(iso_str: str) -> str:
        if not iso_str:
            return "-"
        try:
            dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
            return dt.strftime("%d.%m.%Y")
        except Exception:
            return iso_str[:10]

    def _format_team_knowledge_block(self) -> str:
        header = "=== EKİP HAFIZASI (AI'ya Öğretilen Saha Notları ve Güncel Kurallar) ==="
        if not self.team_knowledge:
            return f"{header}\n(Henüz ekip üyeleri tarafından eklenmiş bilgi bulunmuyor.)"
        lines = []
        for idx, item in enumerate(self.team_knowledge, start=1):
            author = str(item.get("author", "Takım Üyesi")).strip() or "Takım Üyesi"
            date_str = self._format_tr_date(str(item.get("created_at", "")))
            content = str(item.get("content", "")).strip()
            if content:
                lines.append(f"[{idx}] Öğreten: {author} | Tarih: {date_str} | Bilgi: {content}")
        return f"{header}\n" + "\n".join(lines)

    def _build_full_or_rag_pdf_context(self, query: Optional[str] = None, top_k: int = 10) -> tuple[str, list[Chunk]]:
        full_blocks = [f"--- [Sayfa {p}] ---\n{txt}" for p, txt in sorted(self.pages.items())]
        full_text = "\n\n".join(full_blocks)
        if len(full_text) <= 160_000:
            return full_text, (self.chunks[:1] if self.chunks else [])
        chunks = self.retrieve(query or "", top_k=top_k)
        return self._format_context(chunks), chunks

    def _build_dual_source_context(self, query: Optional[str] = None, top_k: int = 10) -> tuple[str, list[Chunk]]:
        pdf_context, fallback_chunks = self._build_full_or_rag_pdf_context(query=query, top_k=top_k)
        team_block = self._format_team_knowledge_block()
        combined = (
            f"=== [RESMİ 2027 SAVAŞAN İHA ŞARTNAMESİ] ===\n"
            f"(Dosya: {self.pdf_name})\n"
            f"{pdf_context}\n\n"
            f"{team_block}"
        )
        return combined, fallback_chunks

    def _init_client(self) -> None:
        api_key = os.getenv("GEMINI_API_KEY", "").strip()
        if api_key and api_key != "buraya_gemini_api_anahtarinizi_yazin":
            self._client = genai.Client(api_key=api_key)
        else:
            self._client = None

    @property
    def is_api_configured(self) -> bool:
        if self._client is None:
            self._init_client()
        return self._client is not None

    @property
    def is_loaded(self) -> bool:
        return bool(self.chunks) and self.pdf_name is not None

    def _require_client(self) -> genai.Client:
        if not self.is_api_configured or self._client is None:
            raise RuntimeError(
                "GEMINI_API_KEY ayarlı değil. Lütfen proje klasöründeki .env dosyasına "
                "geçerli bir GEMINI_API_KEY ekleyip sunucuyu yeniden başlatın."
            )
        return self._client

    def clear(self) -> None:
        self.pdf_path = None
        self.pdf_name = None
        self.total_pages = 0
        self.pages = {}
        self.chunks = []
        self.embeddings = None
        self.idf = {}

    def load_pdf(self, pdf_path: Path, chunk_size: int = 1100, overlap: int = 180) -> dict[str, Any]:
        """Reads a PDF page by page, builds page-numbered chunks, and computes/loads embeddings."""
        if not pdf_path.exists():
            raise FileNotFoundError(f"PDF bulunamadı: {pdf_path}")

        self.clear()

        doc = fitz.open(str(pdf_path))
        try:
            self.total_pages = len(doc)
            chunks: list[Chunk] = []
            pages: dict[int, str] = {}

            for page_idx in range(len(doc)):
                page_num = page_idx + 1
                raw_text = doc[page_idx].get_text("text") or ""
                cleaned = self._clean_page_text(raw_text)
                if not cleaned:
                    continue
                pages[page_num] = cleaned
                for sub_idx, piece in enumerate(self._split_text(cleaned, chunk_size, overlap)):
                    chunks.append(
                        Chunk(
                            page=page_num,
                            chunk_index=sub_idx,
                            text=piece,
                            tokens=tokenize_tr(piece),
                        )
                    )
        finally:
            doc.close()

        if not chunks:
            raise ValueError(
                "PDF içerisinden okunabilir metin çıkarılamadı. Dosya yalnızca taranmış görsellerden oluşuyor olabilir."
            )

        self.pdf_path = pdf_path
        self.pdf_name = pdf_path.name
        self.pages = pages
        self.chunks = chunks
        self._build_idf()

        # Try building or loading embeddings if API key is configured
        if self.is_api_configured:
            try:
                self._ensure_embeddings()
            except Exception as exc:
                logger.warning("Embedding oluşturulamadı, anahtar kelime araması kullanılacak: %s", exc)
                self.embeddings = None

        return self.get_status()

    @staticmethod
    def _clean_page_text(text: str) -> str:
        lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.splitlines()]
        # Collapse excessive blank lines
        cleaned_lines: list[str] = []
        prev_blank = False
        for line in lines:
            if not line:
                if not prev_blank:
                    cleaned_lines.append("")
                prev_blank = True
            else:
                cleaned_lines.append(line)
                prev_blank = False
        return "\n".join(cleaned_lines).strip()

    @staticmethod
    def _split_text(text: str, chunk_size: int, overlap: int) -> list[str]:
        if len(text) <= chunk_size:
            return [text]

        pieces: list[str] = []
        start = 0
        text_len = len(text)
        while start < text_len:
            end = min(start + chunk_size, text_len)
            if end < text_len:
                # Prefer breaking at newline or sentence boundary
                split_at = text.rfind("\n", start + int(chunk_size * 0.6), end)
                if split_at == -1:
                    split_at = text.rfind(". ", start + int(chunk_size * 0.6), end)
                    if split_at != -1:
                        split_at += 1
                if split_at != -1 and split_at > start:
                    end = split_at
            piece = text[start:end].strip()
            if piece:
                pieces.append(piece)
            if end >= text_len:
                break
            start = max(end - overlap, start + 1)
        return pieces

    def _build_idf(self) -> None:
        doc_count = len(self.chunks)
        df: dict[str, int] = {}
        for chunk in self.chunks:
            for tok in set(chunk.tokens):
                df[tok] = df.get(tok, 0) + 1
        self.idf = {
            tok: math.log((doc_count + 1) / (freq + 1)) + 1.0
            for tok, freq in df.items()
        }

    def _cache_key(self) -> str:
        hasher = hashlib.sha256()
        if self.pdf_path and self.pdf_path.exists():
            hasher.update(self.pdf_path.read_bytes())
        hasher.update(str(len(self.chunks)).encode("utf-8"))
        return hasher.hexdigest()[:16]

    def _embed_texts(self, texts: list[str]) -> np.ndarray:
        client = self._require_client()
        models_to_try = (
            [self.active_embedding_model]
            if self.active_embedding_model
            else list(self.embedding_models)
        )

        last_err: Optional[Exception] = None
        for model_name in models_to_try:
            if not model_name:
                continue
            try:
                vectors: list[list[float]] = []
                batch_size = 50
                for i in range(0, len(texts), batch_size):
                    batch = texts[i : i + batch_size]
                    res = client.models.embed_content(model=model_name, contents=batch)
                    if not res.embeddings:
                        raise RuntimeError("Boş embedding yanıtı döndü.")
                    for emb in res.embeddings:
                        vectors.append(list(emb.values))
                arr = np.asarray(vectors, dtype=np.float32)
                norms = np.linalg.norm(arr, axis=1, keepdims=True)
                norms[norms == 0] = 1.0
                self.active_embedding_model = model_name
                return arr / norms
            except Exception as exc:
                last_err = exc
                logger.warning("Embedding modeli (%s) başarısız: %s", model_name, exc)

        raise RuntimeError(f"Embedding oluşturulamadı: {last_err}")

    def _ensure_embeddings(self) -> None:
        if self.embeddings is not None and len(self.embeddings) == len(self.chunks):
            return
        if not self.chunks or not self.is_api_configured:
            return

        cache_file = self.cache_dir / f"emb_{self._cache_key()}.npz"
        if cache_file.exists():
            try:
                data = np.load(cache_file, allow_pickle=False)
                cached = data["embeddings"]
                model_used = str(data["model"]) if "model" in data else None
                if cached.shape[0] == len(self.chunks):
                    self.embeddings = cached
                    if model_used:
                        self.active_embedding_model = model_used
                    logger.info("Embedding önbellekten yüklendi (%s).", cache_file.name)
                    return
            except Exception as exc:
                logger.warning("Embedding önbelleği okunamadı: %s", exc)

        texts = [f"[Sayfa {c.page}]\n{c.text}" for c in self.chunks]
        self.embeddings = self._embed_texts(texts)
        try:
            np.savez_compressed(
                cache_file,
                embeddings=self.embeddings,
                model=self.active_embedding_model or "",
            )
        except Exception as exc:
            logger.warning("Embedding önbelleğe yazılamadı: %s", exc)

    def _keyword_scores(self, query: str) -> np.ndarray:
        q_tokens = tokenize_tr(query)
        scores = np.zeros(len(self.chunks), dtype=np.float32)
        if not q_tokens:
            return scores

        q_set = set(q_tokens)
        for idx, chunk in enumerate(self.chunks):
            if not chunk.tokens:
                continue
            token_counts: dict[str, int] = {}
            for tok in chunk.tokens:
                if tok in q_set:
                    token_counts[tok] = token_counts.get(tok, 0) + 1
            score = 0.0
            for tok, count in token_counts.items():
                idf = self.idf.get(tok, 1.0)
                score += idf * (1.0 + math.log(count))
            # Mild length normalization
            scores[idx] = score / (1.0 + 0.002 * len(chunk.tokens))

        max_score = float(scores.max()) if scores.size else 0.0
        if max_score > 0:
            scores = scores / max_score
        return scores

    def retrieve(self, query: str, top_k: int = 10) -> list[Chunk]:
        if not self.chunks:
            return []

        kw_scores = self._keyword_scores(query)
        sem_scores: Optional[np.ndarray] = None

        if self.is_api_configured:
            try:
                self._ensure_embeddings()
                if self.embeddings is not None:
                    q_vec = self._embed_texts([query])[0]
                    raw_sim = self.embeddings @ q_vec
                    # Normalize cosine similarities to [0, 1]
                    min_s, max_s = float(raw_sim.min()), float(raw_sim.max())
                    if max_s > min_s:
                        sem_scores = (raw_sim - min_s) / (max_s - min_s)
                    else:
                        sem_scores = np.clip(raw_sim, 0.0, 1.0)
            except Exception as exc:
                logger.warning("Anlamsal arama başarısız, anahtar kelime aramasına geçiliyor: %s", exc)

        if sem_scores is not None:
            combined = 0.72 * sem_scores + 0.28 * kw_scores
        else:
            combined = kw_scores

        k = min(top_k, len(self.chunks))
        top_indices = np.argsort(combined)[::-1][:k]
        selected = [self.chunks[int(i)] for i in top_indices]
        # Order selected chunks by page number for cleaner LLM reading flow
        selected.sort(key=lambda c: (c.page, c.chunk_index))
        return selected

    @staticmethod
    def _format_context(chunks: list[Chunk]) -> str:
        blocks = [f"--- [Sayfa {c.page}] ---\n{c.text}" for c in chunks]
        return "\n\n".join(blocks)

    @staticmethod
    def _extract_cited_pages(text: str, fallback_chunks: list[Chunk]) -> list[int]:
        pages = sorted({int(m.group(1)) for m in _PAGE_CITE_RE.finditer(text)})
        if pages:
            return pages
        return sorted({c.page for c in fallback_chunks})

    def _generate(self, prompt: str, system_instruction: str, temperature: float = 0.2) -> str:
        client = self._require_client()
        response = client.models.generate_content(
            model=self.model_name,
            contents=prompt,
            config=types.GenerateContentConfig(
                system_instruction=system_instruction,
                temperature=temperature,
            ),
        )
        return (response.text or "").strip()

    def answer_question(
        self,
        question: str,
        history: Optional[list[dict[str, str]]] = None,
        top_k: int = 10,
    ) -> dict[str, Any]:
        if not self.is_loaded:
            raise ValueError("Henüz yüklü bir şartname PDF'i yok. Lütfen önce bir PDF yükleyin.")

        # Enrich retrieval query slightly with last user turn if question is very short
        retrieval_query = question
        if history and len(question.split()) <= 5:
            last_user_msgs = [m.get("content", "") for m in history if m.get("role") == "user"]
            if last_user_msgs:
                retrieval_query = f"{last_user_msgs[-1]} {question}"

        dual_context, fallback_chunks = self._build_dual_source_context(query=retrieval_query, top_k=top_k)

        history_block = ""
        if history:
            recent = history[-6:]
            formatted_turns = []
            for turn in recent:
                role_label = "Kullanıcı" if turn.get("role") == "user" else "Asistan"
                content = (turn.get("content") or "").strip()
                if content:
                    formatted_turns.append(f"{role_label}: {content[:600]}")
            if formatted_turns:
                history_block = "ÖNCEKİ SOHBET BAĞLAMI:\n" + "\n".join(formatted_turns) + "\n\n"

        prompt = (
            f"{dual_context}\n\n"
            f"{history_block}"
            f"KULLANICI SORUSU:\n{question}\n\n"
            "Önce EKİP HAFIZASI ve RESMİ ŞARTNAME bölümlerinin ikisini de kontrol et. "
            "Soru her iki kaynakla da tamamen alakasızsa yalnızca [[OFF_TOPIC]] döndür. "
            "İlgiliyse Türkçe, net, emojisiz ve maddeli cevap ver: resmi şartname bilgileri için [Sayfa X], "
            "ekip hafızasından gelen bilgiler için [Ekip Notu — İsim] formatında kaynak ve öğreten kişi adını belirt."
        )

        answer = self._generate(prompt, system_instruction=CHAT_SYSTEM_PROMPT, temperature=0.15)
        if OFF_TOPIC_TOKEN in answer:
            return {"answer": self._pick_off_topic_response(), "sources": []}

        sources = self._extract_cited_pages(answer, fallback_chunks)
        return {"answer": answer, "sources": sources}

    def generate_summary(self) -> dict[str, Any]:
        if not self.is_loaded:
            raise ValueError("Henüz yüklü bir şartname PDF'i yok. Lütfen önce bir PDF yükleyin.")

        dual_context, fallback_chunks = self._build_dual_source_context()

        prompt = (
            f"{dual_context}\n\n"
            "Lütfen bu şartnamenin en kritik noktalarını aşağıdaki başlıklar halinde, "
            "kısa, net, okunaklı maddeler (gerekirse küçük Markdown tabloları) ile özetle. "
            "Her kritik bilginin, sayının, tarihin ve kuralın yanına mutlaka [Sayfa X] formatında kaynak ekle. "
            "EKİP HAFIZASI bölümünde bu başlıklarla ilgili kritik bir ekip notu veya güncelleme varsa onu da "
            "[Ekip Notu — İsim] etiketiyle ekle:\n"
            "1. Yarışma Takvimi ve Önemli Tarihler\n"
            "2. Fiziksel ve Teknik Sınırlar (Ağırlık, boyut, sistem kısıtları)\n"
            "3. Savaşan İHA (Kilitlenme) ve Kamikaze (QR) Görev Kuralları\n"
            "4. Puanlama Sistemi ve Ağırlıklar\n"
            "5. Cezalar, Güvenlik İhlalleri ve Diskalifiye Kuralları\n\n"
            "Kaynaklarda geçmeyen hiçbir bilgiyi ekleme. Asla emoji kullanma."
        )

        answer = self._generate(prompt, system_instruction=CHAT_SYSTEM_PROMPT, temperature=0.15)
        sources = self._extract_cited_pages(answer, fallback_chunks)
        return {"answer": answer, "sources": sources}

    def teach(
        self,
        action: str = "start",
        topic_index: int = 0,
        user_answer: Optional[str] = None,
        last_question: Optional[str] = None,
    ) -> dict[str, Any]:
        if not self.is_loaded:
            raise ValueError("Henüz yüklü bir şartname PDF'i yok. Lütfen önce bir PDF yükleyin.")

        total_topics = len(TEACH_TOPICS)
        safe_index = max(0, min(topic_index, total_topics - 1))
        topic = TEACH_TOPICS[safe_index]

        chunks = self.retrieve(f"{topic['title']} {topic['query']}", top_k=12)
        context = self._format_context(chunks)
        team_block = self._format_team_knowledge_block()

        if action == "evaluate" and user_answer:
            prompt = (
                f"ŞARTNAME BAĞLAMI ({self.pdf_name}):\n{context}\n\n"
                f"{team_block}\n\n"
                f"AKTİF MODÜL: {safe_index + 1}/{total_topics} — {topic['title']}\n"
                f"DAHA ÖNCE SORULAN TEST SORUSU:\n{last_question or '(Belirtilmedi)'}\n\n"
                f"KULLANICININ CEVABI:\n{user_answer}\n\n"
                "Görev:\n"
                "1. Kullanıcının cevabını şartnameye göre değerlendir: başlangıçta net şekilde "
                "**Doğru**, **Kısmen Doğru** veya **Yanlış** ifadesini kullan (emoji kullanma).\n"
                "2. Doğru cevabı ve nedenini 2-3 kısa maddede açıkla, mutlaka [Sayfa X] kaynağı ekle.\n"
                "3. Kısa bir motivasyon cümlesiyle sonraki konuya geçmeye hazır olup olmadığını belirt "
                "(yeni soru sorma, sadece değerlendirmeyi tamamla)."
            )
            answer = self._generate(prompt, system_instruction=CHAT_SYSTEM_PROMPT, temperature=0.2)
            has_next = safe_index + 1 < total_topics
            return {
                "answer": answer,
                "sources": self._extract_cited_pages(answer, chunks),
                "mode": "evaluated",
                "topic_index": safe_index,
                "topic_title": topic["title"],
                "total_topics": total_topics,
                "next_topic_index": safe_index + 1 if has_next else None,
                "next_topic_title": TEACH_TOPICS[safe_index + 1]["title"] if has_next else None,
            }

        # Default: teach the selected topic + ask 1 test question
        prompt = (
            f"ŞARTNAME BAĞLAMI ({self.pdf_name}):\n{context}\n\n"
            f"{team_block}\n\n"
            f"MODÜL {safe_index + 1}/{total_topics}: {topic['title']}\n\n"
            "Görev:\n"
            "1. Bu konuyu bir AVES İHA Takımı üyesine öğretiyormuş gibi sade, akıcı ve maddeli Türkçe ile özetle.\n"
            "2. Her kritik bilginin yanına mutlaka [Sayfa X] formatında kaynak ekle.\n"
            "3. Anlatımın sonunda '### Kendini Test Et' başlığı altında, bu konudan 1 adet kısa "
            "çoktan seçmeli (A, B, C, D şıklı) soru sor. Doğru cevabı ŞİMDİ SÖYLEME, kullanıcının cevaplamasını bekle. Asla emoji kullanma."
        )
        answer = self._generate(prompt, system_instruction=CHAT_SYSTEM_PROMPT, temperature=0.25)
        has_next = safe_index + 1 < total_topics
        return {
            "answer": answer,
            "sources": self._extract_cited_pages(answer, chunks),
            "mode": "question",
            "topic_index": safe_index,
            "topic_title": topic["title"],
            "total_topics": total_topics,
            "next_topic_index": safe_index + 1 if has_next else None,
            "next_topic_title": TEACH_TOPICS[safe_index + 1]["title"] if has_next else None,
        }

    def get_page_text(self, page_num: int) -> dict[str, Any]:
        if not self.is_loaded:
            raise ValueError("Henüz yüklü bir şartname PDF'i yok.")
        if page_num not in self.pages:
            raise ValueError(f"Sayfa {page_num} bulunamadı (Toplam {self.total_pages} sayfa).")
        return {
            "page": page_num,
            "total_pages": self.total_pages,
            "pdf_name": self.pdf_name,
            "text": self.pages[page_num],
        }

    def get_status(self) -> dict[str, Any]:
        return {
            "loaded": self.is_loaded,
            "pdf_name": self.pdf_name,
            "total_pages": self.total_pages,
            "chunk_count": len(self.chunks),
            "embeddings_ready": self.embeddings is not None,
            "api_configured": self.is_api_configured,
            "topics": [
                {"index": idx, "title": t["title"]}
                for idx, t in enumerate(TEACH_TOPICS)
            ],
        }
