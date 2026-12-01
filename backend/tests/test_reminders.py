"""WhatsApp follow-up reminders: department bifurcation, consent, idempotency, channels,
the assistant's human-confirmed action, and the Groq -> Claude LLM fallback."""
import datetime as dt
import itertools

import pytest

from app import clock
from app.config import get_settings
from app.models import (
    Consent,
    EncounterStatus,
    MessageEvent,
    ScheduledMessage,
    User,
)
from app.services import channels, llm
from tests.helpers import make_encounter

_n = itertools.count(1)


def _discharged(db, coordinator: str, department: str, *, consent=True, phone=True,
                revoked=False):
    """A patient discharged 3 days ago, routed to `coordinator`."""
    coord = db.query(User).filter_by(username=coordinator).one()
    enc = make_encounter(db, next(_n) % 50, department=department)
    n = next(_n)
    enc.patient.full_name = f"Remi {chr(65 + n % 26)}{chr(65 + n // 26 % 26)}test"
    enc.patient.mrn = f"P7{enc.patient.id:05d}"
    enc.patient.phone_e164 = "+919800012345" if phone else None
    enc.status = EncounterStatus.DISCHARGED
    enc.discharged_at = clock.now() - dt.timedelta(days=3)
    enc.assigned_coordinator_id = coord.id
    if consent:
        db.add(Consent(patient_id=enc.patient.id, channel="whatsapp", language="en",
                       purposes=["reminders", "checkins"], method="verbal_witnessed",
                       revoked_at=clock.now() if revoked else None))
    db.commit()
    return enc


def _ids(rows):
    return {r["encounter_id"] for r in rows}


# ------------------------------------------------------------------ department bifurcation
def test_cardiology_coordinator_reaches_only_own_department(login, db):
    mine = _discharged(db, "suresh", "Cardiology")
    other_dept = _discharged(db, "suresh", "Neurology")   # wrongly routed: still excluded
    other_coord = _discharged(db, "coordanita", "Cardiology")
    c = login("suresh")  # Cardiology coordinator
    pv = c.get("/api/reminders/preview").json()
    seen = _ids(pv["eligible"]) | _ids(pv["skipped"])
    assert mine.id in seen and other_dept.id not in seen and other_coord.id not in seen
    assert pv["scope"] == "Cardiology"
    # Posting someone else's ids directly does not send to them
    r = c.post("/api/reminders/send", json={"encounter_ids": [other_dept.id, other_coord.id]})
    assert r.status_code == 200
    assert not r.json()["sent"]
    assert {s["reason"] for s in r.json()["skipped"]} == {"Not one of your patients"}


def test_only_coordinators_can_send(login):
    for role in ("clinician", "frontdesk", "admin", "leader"):
        assert login(role).post("/api/reminders/send",
                                json={"encounter_ids": [1]}).status_code == 403


# ------------------------------------------------------------------ per-patient checks
def test_consent_phone_and_idempotency(login, db):
    ok = _discharged(db, "suresh", "Cardiology")
    no_consent = _discharged(db, "suresh", "Cardiology", consent=False)
    revoked = _discharged(db, "suresh", "Cardiology", revoked=True)
    no_phone = _discharged(db, "suresh", "Cardiology", phone=False)
    c = login("suresh")
    pv = c.get("/api/reminders/preview").json()
    reasons = {r["encounter_id"]: r["reason"] for r in pv["skipped"]}
    assert ok.id in _ids(pv["eligible"])
    assert reasons[no_consent.id] == reasons[revoked.id] == "No WhatsApp consent for reminders"
    assert reasons[no_phone.id] == "No phone number on file"

    r = c.post("/api/reminders/send", json={"encounter_ids": [ok.id]}).json()
    assert _ids(r["sent"]) == {ok.id} and r["channel"] == "simulator"
    msg = db.query(ScheduledMessage).filter_by(encounter_id=ok.id).one()
    assert msg.status.value == "SENT" and msg.params_json["via"] == "dashboard"
    body = db.query(MessageEvent).filter_by(encounter_id=ok.id).one().body
    assert "112" in body and "mg" not in body  # no clinical detail, emergency line present
    again = c.post("/api/reminders/send", json={"encounter_ids": [ok.id]}).json()
    assert not again["sent"] and again["skipped"][0]["reason"] == "Already reminded today"


def test_whatsapp_cloud_needs_credentials_then_uses_template(login, db, monkeypatch):
    enc = _discharged(db, "suresh", "Cardiology")
    s = get_settings()
    monkeypatch.setattr(s, "channel_mode", "whatsapp_cloud")
    c = login("suresh")
    r = c.post("/api/reminders/send", json={"encounter_ids": [enc.id]})
    assert r.status_code == 503 and r.json()["error"]["code"] == "channel_not_ready"

    monkeypatch.setattr(s, "whatsapp_token", "test-token")
    monkeypatch.setattr(s, "whatsapp_phone_number_id", "12345")
    sent = {}

    class Resp:
        status_code = 200

        @staticmethod
        def json():
            return {"messages": [{"id": "wamid.TEST"}]}

    def fake_post(url, headers, json, timeout):
        sent.update(url=url, body=json)
        return Resp()
    monkeypatch.setattr(channels.httpx, "post", fake_post)
    r = c.post("/api/reminders/send", json={"encounter_ids": [enc.id]}).json()
    assert _ids(r["sent"]) == {enc.id}
    assert sent["url"].endswith("/12345/messages")
    assert sent["body"]["type"] == "template"
    assert sent["body"]["template"]["name"] == s.whatsapp_reminder_template
    assert sent["body"]["to"] == "919800012345"


# ------------------------------------------------------------------ assistant command
def _ask(c, message, conv=None):
    r = c.post("/api/assistant/chat", json={"message": message, "conversation_id": conv})
    assert r.status_code == 200, r.text
    return r.json()


def test_assistant_prepares_and_only_sends_after_confirm(login, db):
    enc = _discharged(db, "suresh", "Cardiology")
    c = login("suresh")
    out = _ask(c, "Trigger follow-up reminders to my patients")
    m = out["message"]
    assert m["action"]["state"] == "pending" and m["action"]["count"] >= 1
    assert "Nothing has been sent" in m["text"]
    assert not db.query(ScheduledMessage).filter_by(encounter_id=enc.id).count()

    # Another coordinator cannot confirm it
    assert login("coordinator").post(f"/api/assistant/actions/{m['id']}",
                                     json={"decision": "confirm"}).status_code == 404

    done = c.post(f"/api/assistant/actions/{m['id']}", json={"decision": "confirm"})
    assert done.status_code == 200, done.text
    assert "Sent WhatsApp reminders" in done.json()["message"]["text"]
    assert db.query(ScheduledMessage).filter_by(encounter_id=enc.id).one().params_json[
        "via"] == "assistant"
    again = c.post(f"/api/assistant/actions/{m['id']}", json={"decision": "confirm"})
    assert again.status_code == 409  # never twice
    hist = c.get("/api/assistant/history",
                 params={"conversation_id": out["conversation_id"]}).json()["messages"]
    assert next(x for x in hist if x["id"] == m["id"])["action"]["state"] == "sent"


def test_typed_yes_confirms_and_cancel_cancels(login, db):
    _discharged(db, "suresh", "Cardiology")
    c = login("suresh")
    out = _ask(c, "send follow-up reminders to my high risk patients")
    if out["message"].get("action"):
        cancelled = _ask(c, "cancel", out["conversation_id"])
        assert cancelled["message"]["text"].startswith("Cancelled")
    out = _ask(c, "Trigger follow-up reminders to my patients")
    assert out["message"]["action"]["state"] == "pending"
    yes = _ask(c, "yes", out["conversation_id"])
    assert "Sent WhatsApp reminders" in yes["message"]["text"]


def test_prepared_action_expires(login, db):
    _discharged(db, "suresh", "Cardiology")
    c = login("suresh")
    m = _ask(c, "Trigger follow-up reminders to my patients")["message"]
    clock.advance(20 * 60)
    r = c.post(f"/api/assistant/actions/{m['id']}", json={"decision": "confirm"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "action_expired"


def test_other_roles_cannot_trigger_reminders_from_chat(login):
    m = _ask(login("clinician"), "Trigger follow-up reminders to my patients")["message"]
    assert "action" not in m and "refused_not_permitted" in m["guardrails"]


# ------------------------------------------------------------------ LLM fallback
def test_claude_answers_when_groq_fails(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "llm_provider", "groq")
    monkeypatch.setattr(s, "llm_api_key", "groq-key")
    monkeypatch.setattr(s, "anthropic_api_key", "claude-key")

    def groq_down(*a, **k):
        raise llm.LLMUnavailable("provider returned HTTP 429")
    monkeypatch.setattr(llm, "_groq", groq_down)
    monkeypatch.setattr(llm, "_claude", lambda *a, **k: {"ok": True})
    assert llm.chat_json("sys", "user") == {"ok": True}
    assert llm.last_model() == s.claude_model

    def claude_down(*a, **k):
        raise llm.LLMUnavailable("claude returned HTTP 400")
    monkeypatch.setattr(llm, "_claude", claude_down)
    with pytest.raises(llm.LLMUnavailable, match="groq.*claude"):
        llm.chat_json("sys", "user")


def test_claude_alone_turns_ai_on(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "llm_provider", "")
    monkeypatch.setattr(s, "llm_api_key", "")
    monkeypatch.setattr(s, "anthropic_api_key", "claude-key")
    assert llm.enabled() and llm.model_name() == s.claude_model


def test_json_is_extracted_from_wrapped_text():
    assert llm._parse('Here you go: {"a": 1} hope that helps') == {"a": 1}
    with pytest.raises(llm.LLMUnavailable):
        llm._parse("no json here")
