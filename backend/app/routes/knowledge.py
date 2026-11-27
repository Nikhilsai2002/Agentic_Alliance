"""Admin: clinical guideline library the AI may cite (upload, activate, test search)."""
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import GuidelineDoc, KnowledgeChunk, Role, User
from app.security import require_role
from app.services import audit_chain, knowledge, present

router = APIRouter(prefix="/api/guidelines", tags=["knowledge"])
ADMIN = require_role(Role.ADMIN)
READERS = require_role(Role.ADMIN, Role.CLINICIAN)


def _out(db: Session, d: GuidelineDoc) -> dict:
    return {"id": d.id, "title": d.title, "filename": d.filename, "size_bytes": d.size_bytes,
            "passages": d.chunk_count, "indexed": d.chunk_count > 0, "is_active": d.is_active,
            "uploaded_by": present.user_name(db, d.uploaded_by),
            "created_at": present.iso(d.created_at), "preview": (d.text or "")[:300]}


@router.get("")
def list_docs(db: Session = Depends(get_db), _: User = Depends(READERS)):
    return [_out(db, d) for d in db.scalars(select(GuidelineDoc).order_by(GuidelineDoc.id.desc()))]


@router.post("", status_code=201)
async def upload(file: UploadFile = File(...), title: str = Form(""),
                 db: Session = Depends(get_db), user: User = Depends(ADMIN)):
    data = await file.read()
    name = (file.filename or "guideline").rsplit("/", 1)[-1][:200]
    try:
        text = knowledge.extract_text(name, data)
    except knowledge.ExtractionError as exc:
        raise HTTPException(422, {"code": "unreadable", "message": str(exc)}) from None
    ext = "." + name.rsplit(".", 1)[-1].lower()
    d = GuidelineDoc(title=(title.strip() or name.rsplit(".", 1)[0])[:200], filename=name,
                     content_type=knowledge.ALLOWED_TYPES[ext], size_bytes=len(data), data=data,
                     text=text, uploaded_by=user.id)
    db.add(d)
    db.flush()
    d.chunk_count = knowledge.index(db, "guideline", d.id, text)
    audit_chain.record(db, user, "guideline.upload", "guideline", d.id,
                       {"title": d.title, "passages": d.chunk_count})
    db.commit()
    return _out(db, d)


class DocIn(BaseModel):
    title: str = Field(min_length=2, max_length=200)
    is_active: bool = True


@router.put("/{doc_id}")
def update(doc_id: int, body: DocIn, db: Session = Depends(get_db), user: User = Depends(ADMIN)):
    d = db.get(GuidelineDoc, doc_id)
    if not d:
        raise HTTPException(404, {"code": "not_found", "message": "Guideline not found"})
    d.title, d.is_active = body.title.strip(), body.is_active
    audit_chain.record(db, user, "guideline.update", "guideline", d.id, body.model_dump())
    db.commit()
    return _out(db, d)


@router.delete("/{doc_id}", status_code=204)
def remove(doc_id: int, db: Session = Depends(get_db), user: User = Depends(ADMIN)):
    d = db.get(GuidelineDoc, doc_id)
    if not d:
        raise HTTPException(404, {"code": "not_found", "message": "Guideline not found"})
    db.execute(delete(KnowledgeChunk).where(KnowledgeChunk.source_type == "guideline",
                                            KnowledgeChunk.source_id == d.id))
    audit_chain.record(db, user, "guideline.delete", "guideline", d.id, {"title": d.title})
    db.delete(d)
    db.commit()
    return Response(status_code=204)


@router.get("/{doc_id}/file")
def file(doc_id: int, db: Session = Depends(get_db), _: User = Depends(READERS)):
    d = db.get(GuidelineDoc, doc_id)
    if not d:
        raise HTTPException(404, {"code": "not_found", "message": "Guideline not found"})
    return Response(d.data, media_type=d.content_type, headers={
        "Content-Disposition": f'inline; filename="{d.filename}"', "X-Content-Type-Options": "nosniff"})


@router.get("/search")
def search(q: str = Query(min_length=2), db: Session = Depends(get_db),
           _: User = Depends(READERS)):
    """Test what the AI would retrieve for a question (keyword TF-IDF retrieval)."""
    hits = knowledge.search(db, q, "guideline", k=5)
    return {"query": q, "results": hits,
            "label": "Keyword retrieval (TF-IDF) over active guidelines; no external service"}
