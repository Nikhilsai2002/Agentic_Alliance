"""Clinical knowledge: text extraction, chunking and keyword retrieval (TF-IDF).

Guidelines (uploaded by Admin) ground the AI's recommendations; a patient's uploaded
reports give context. Retrieval is TF-IDF cosine similarity from scikit-learn — no
external embedding service — and every passage keeps its source for citation.
"""
from __future__ import annotations

import io
import re

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.models import ClinicalReport, GuidelineDoc, KnowledgeChunk

MAX_UPLOAD_BYTES = 8 * 1024 * 1024
ALLOWED_TYPES = {".pdf": "application/pdf", ".txt": "text/plain", ".md": "text/markdown"}
MIN_SIMILARITY = 0.05


class ExtractionError(ValueError):
    pass


def extract_text(filename: str, data: bytes) -> str:
    ext = ("." + filename.rsplit(".", 1)[-1].lower()) if "." in filename else ""
    if ext not in ALLOWED_TYPES:
        raise ExtractionError("Upload a PDF, TXT or MD file")
    if len(data) > MAX_UPLOAD_BYTES:
        raise ExtractionError("File is larger than 8 MB")
    if ext == ".pdf":
        if not data.startswith(b"%PDF"):
            raise ExtractionError("This does not look like a PDF file")
        from pypdf import PdfReader
        from pypdf.errors import PdfReadError

        try:
            reader = PdfReader(io.BytesIO(data))
            text = "\n".join((p.extract_text() or "") for p in reader.pages[:60])
        except (PdfReadError, ValueError, KeyError) as exc:
            raise ExtractionError(f"Could not read the PDF ({type(exc).__name__})") from None
    else:
        text = data.decode("utf-8", errors="replace")
    text = re.sub(r"[ \t]+", " ", text).strip()
    if len(text) < 20:
        raise ExtractionError("No readable text found (a scanned image PDF needs OCR first)")
    return text


def chunk(text: str, size: int = 700, overlap: int = 120) -> list[str]:
    """Split on paragraphs, then pack into ~size-character passages with a small overlap."""
    paras = [p.strip() for p in re.split(r"\n\s*\n|\n(?=[A-Z0-9#•\-])", text) if p.strip()]
    chunks, cur = [], ""
    for p in paras:
        if len(cur) + len(p) + 1 <= size:
            cur = f"{cur}\n{p}".strip()
            continue
        if cur:
            chunks.append(cur)
        while len(p) > size:
            chunks.append(p[:size])
            p = p[size - overlap:]
        cur = p
    if cur:
        chunks.append(cur)
    return chunks


def index(db: Session, source_type: str, source_id: int, text: str,
          patient_id: int | None = None) -> int:
    db.execute(delete(KnowledgeChunk).where(KnowledgeChunk.source_type == source_type,
                                            KnowledgeChunk.source_id == source_id))
    parts = chunk(text)
    db.add_all([KnowledgeChunk(source_type=source_type, source_id=source_id, idx=i, text=t,
                               patient_id=patient_id) for i, t in enumerate(parts)])
    return len(parts)


def search(db: Session, query: str, source_type: str, patient_id: int | None = None,
           k: int = 4) -> list[dict]:
    q = select(KnowledgeChunk).where(KnowledgeChunk.source_type == source_type)
    if source_type == "guideline":
        active = select(GuidelineDoc.id).where(GuidelineDoc.is_active.is_(True))
        q = q.where(KnowledgeChunk.source_id.in_(active))
    if patient_id is not None:
        q = q.where(KnowledgeChunk.patient_id == patient_id)
    rows = list(db.scalars(q))
    if not rows or not query.strip():
        return []
    vec = TfidfVectorizer(stop_words="english", ngram_range=(1, 2), sublinear_tf=True)
    try:
        m = vec.fit_transform([r.text for r in rows] + [query])
    except ValueError:  # empty vocabulary
        return []
    sims = cosine_similarity(m[-1], m[:-1]).ravel()
    best = sims.argsort()[::-1][:k]
    titles = _titles(db, source_type, {rows[i].source_id for i in best})
    return [{"source_type": source_type, "source_id": rows[i].source_id,
             "title": titles.get(rows[i].source_id, "document"), "passage": rows[i].idx + 1,
             "score": round(float(sims[i]), 3), "text": rows[i].text}
            for i in best if sims[i] >= MIN_SIMILARITY]


def _titles(db: Session, source_type: str, ids: set[int]) -> dict[int, str]:
    if not ids:
        return {}
    if source_type == "guideline":
        return {d.id: d.title for d in db.scalars(select(GuidelineDoc).where(GuidelineDoc.id.in_(ids)))}
    return {r.id: r.filename for r in db.scalars(
        select(ClinicalReport).where(ClinicalReport.id.in_(ids)))}
