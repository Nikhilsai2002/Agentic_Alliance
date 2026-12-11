"""Multi-agent CareBot: orchestrator + Outreach / Worklist / Escalation agents, patient email,
human-confirmed actions. Claude is replaced by a scripted fake: no real API calls."""
import datetime as dt
import itertools
import json
import re
from types import SimpleNamespace

import pytest

from app import clock
from app.config import get_settings
from app.models import (
    Appointment,
    CarePlan,
    Consent,
    EncounterStatus,
    Escalation,
    FollowUpRecord,
    Intervention,
    InterventionStatus,
    ScheduledMessage,
    User,
)
from app.services import llm, mailer, patient_email
from app.services.agents import core, escalation, orchestrator, outreach, worklist
from tests.helpers import make_encounter

_n = itertools.count(1)


def _patient(db, *, email=True, email_consent=True, appt_days: float | None = 3,
             appt_status="BOOKED", coordinator="suresh", department="Cardiology"):
    """A Cardiology patient discharged 3 days ago, routed to `coordinator`."""
    coord = db.query(User).filter_by(username=coordinator).one()
    doctor = db.query(User).filter_by(username="drravi").one()
    enc = make_encounter(db, next(_n) % 50, department=department)
    n = next(_n)
    p = enc.patient
    p.full_name = f"Ojas {chr(65 + n % 26)}{chr(65 + n // 26 % 26)}agent"
    p.mrn = f"P6{p.id:05d}"
    p.phone_e164 = "+919800012345"
    p.email = f"ojas{n}@example.com" if email else None
    enc.status = EncounterStatus.DISCHARGED
    enc.discharged_at = clock.now() - dt.timedelta(days=3)
    enc.assigned_coordinator_id = coord.id
    enc.attending_clinician_id = doctor.id
    if email and email_consent:
        db.add(Consent(patient_id=p.id, channel="email", language="en", purposes=["reminders"],
                       method="verbal_witnessed"))
    db.add(Consent(patient_id=p.id, channel="whatsapp", language="en",
                   purposes=["reminders"], method="verbal_witnessed"))
    if appt_days is not None:
        db.add(Appointment(encounter_id=enc.id, starts_at=clock.now() + dt.timedelta(days=appt_days),
                           location="Cardiology OPD", status=appt_status))
    db.commit()
    return enc


# ------------------------------------------------------------------ patient email service
def test_email_preview_skips_with_reasons(db):
    ok = _patient(db)
    no_email = _patient(db, email=False)
    no_consent = _patient(db, email_consent=False)
    no_appt = _patient(db, appt_days=None)
    later = _patient(db, appt_days=20)
    suresh = db.query(User).filter_by(username="suresh").one()
    b = patient_email.build(db, suresh, "appointment_reminder")
    eligible = {c.enc.id for c in b.eligible}
    reasons = {c.enc.id: c.reason for c in b.skipped}
    assert ok.id in eligible
    assert reasons[no_email.id] == "No email address on file"
    assert reasons[no_consent.id] == "No email consent for reminders"
    assert reasons[no_appt.id].startswith("No booked appointment")
    assert reasons[later.id].startswith("No booked appointment in the next 7 days")
    assert later.id in {c.enc.id for c in patient_email.build(
        db, suresh, "appointment_reminder", days_ahead=30).eligible}


def test_email_is_built_from_the_record_and_sent_once_a_day(db):
    enc = _patient(db)
    suresh = db.query(User).filter_by(username="suresh").one()
    before = len(mailer.OUTBOX)
    r = patient_email.send(db, suresh, [enc.id], "appointment_reminder")
    assert [x["encounter_id"] for x in r["sent"]] == [enc.id]
    msg = mailer.OUTBOX[before]
    body = msg.get_body(("plain",)).get_content()
    appt = db.query(Appointment).filter_by(encounter_id=enc.id).one()
    day, time = patient_email.when_text(appt.starts_at)
    assert msg["To"] == enc.patient.email
    assert day in body and time in body and "Dr. Ravi" in body and "Cardiology OPD" in body
    assert "112" in body and "Suresh" in body
    row = db.query(ScheduledMessage).filter_by(encounter_id=enc.id, channel="email").one()
    assert row.params_json["sent_by"] == suresh.id
    again = patient_email.send(db, suresh, [enc.id], "appointment_reminder")
    assert not again["sent"] and again["skipped"][0]["reason"] == "Already emailed today for this"


def test_redirect_sends_every_email_to_one_inbox(db, monkeypatch):
    monkeypatch.setattr(get_settings(), "patient_email_redirect", "demo-inbox@example.org")
    enc = _patient(db)
    suresh = db.query(User).filter_by(username="suresh").one()
    before = len(mailer.OUTBOX)
    patient_email.send(db, suresh, [enc.id], "follow_up_check_in")
    msg = mailer.OUTBOX[before]
    assert msg["To"] == "demo-inbox@example.org"
    assert enc.patient.full_name in msg["Subject"]
    assert enc.patient.email in msg.get_body(("plain",)).get_content()


def test_other_coordinators_patients_cannot_be_emailed(db):
    theirs = _patient(db, coordinator="coordanita", department="General Medicine")
    suresh = db.query(User).filter_by(username="suresh").one()
    r = patient_email.send(db, suresh, [theirs.id], "appointment_reminder")
    assert not r["sent"] and r["skipped"][0]["reason"] == "Not one of your patients"


# ------------------------------------------------------------------ fake Claude
def _tool(name, args, i=1):
    return SimpleNamespace(type="tool_use", id=f"tu_{name}_{i}", name=name, input=args)


def _text(t):
    return SimpleNamespace(type="text", text=t)


def _resp(*blocks):
    stop = "tool_use" if any(b.type == "tool_use" for b in blocks) else "end_turn"
    return SimpleNamespace(stop_reason=stop, content=list(blocks))


def _has_results(messages) -> bool:
    last = messages[-1]["content"]
    return isinstance(last, list) and any(isinstance(b, dict) and b.get("type") == "tool_result"
                                          for b in last)


class FakeClaude:
    """Answers per agent (by system prompt) from a script: {system: [responses...]}."""

    def __init__(self, script):
        self.script, self.calls = script, []
        self.beta = self.messages = self

    def with_options(self, **_):
        return self

    def create(self, **kw):
        self.calls.append(kw)
        return self.script(kw)


@pytest.fixture
def claude(monkeypatch):
    monkeypatch.setattr(get_settings(), "anthropic_api_key", "test-key")
    holder = {}

    def install(script):
        fake = FakeClaude(script)
        monkeypatch.setattr(llm, "claude_client", lambda: fake)
        holder["fake"] = fake
        return fake
    return install


def _ask(c, message, conv=None):
    r = c.post("/api/assistant/chat", json={"message": message, "conversation_id": conv})
    assert r.status_code == 200, r.text
    return r.json()


def _first_token(kw) -> str:
    m = re.search(r"\[\[(PT\d+)\]\]", json.dumps(kw["messages"][0]["content"]))
    return m.group(1) if m else "PT1"


# ------------------------------------------------------------------ outreach end to end
def test_push_reminders_prepares_emails_and_sends_only_after_confirm(login, db, claude):
    enc = _patient(db)

    def script(kw):
        msgs = kw["messages"]
        if kw["system"] == orchestrator.SYSTEM:
            if not _has_results(msgs):
                return _resp(_tool("outreach_agent", {
                    "task": "Email appointment reminders to all my current follow-up patients"}))
            return _resp(_text("Appointment reminder emails are ready for your follow-up "
                               "patients. Press Confirm to send them."))
        assert kw["system"] == outreach.SYSTEM
        if not _has_results(msgs):
            return _resp(_tool("prepare_email_reminders", {"purpose": "appointment_reminder"}))
        return _resp(_text("Prepared action a1; the coordinator must confirm."))
    fake = claude(script)

    c = login("suresh")
    before = len(mailer.OUTBOX)
    out = _ask(c, "Push reminders to all the current follow-up patients")
    m = out["message"]
    assert m["mode"] == "ai" and m["agents"] == ["Outreach agent"]
    act = m["actions"][0]
    assert act["type"] == "send_email_reminders" and act["state"] == "pending"
    assert any(enc.patient.full_name in d for d in act["details"])
    assert act["preview"]["subject"].startswith("Reminder: your follow-up appointment")
    assert len(mailer.OUTBOX) == before  # nothing sent yet

    # The AI never saw names, MRNs or email addresses
    sent = json.dumps([k["messages"] for k in fake.calls], default=str)
    assert enc.patient.full_name not in sent and enc.patient.mrn not in sent
    assert enc.patient.email not in sent

    # Someone else cannot confirm it
    assert login("coordinator").post(f"/api/assistant/actions/{m['id']}", json={
        "decision": "confirm", "action_id": "a1"}).status_code == 404
    done = c.post(f"/api/assistant/actions/{m['id']}",
                  json={"decision": "confirm", "action_id": "a1"})
    assert done.status_code == 200, done.text
    assert "Emailed" in done.json()["message"]["text"]
    assert any(x["To"] == enc.patient.email for x in mailer.OUTBOX[before:])
    again = c.post(f"/api/assistant/actions/{m['id']}",
                   json={"decision": "confirm", "action_id": "a1"})
    assert again.status_code == 409
    hist = c.get("/api/assistant/history",
                 params={"conversation_id": out["conversation_id"]}).json()["messages"]
    assert next(x for x in hist if x["id"] == m["id"])["actions"][0]["state"] == "sent"


# ------------------------------------------------------------------ several agents, one request
def test_escalation_and_call_log_are_separate_confirmations(login, db, claude):
    enc = _patient(db)

    def script(kw):
        msgs, system = kw["messages"], kw["system"]
        if system == orchestrator.SYSTEM:
            if not _has_results(msgs):
                tok = _first_token(kw)
                return _resp(
                    _tool("escalation_agent", {"task": f"Escalate [[{tok}]]: reports chest "
                                                       "pain since morning"}),
                    _tool("worklist_agent", {"task": f"Log a reached call with [[{tok}]]; "
                                                     "patient reports chest pain"}, 2))
            return _resp(_text("An escalation and a call log are ready. Press Confirm on each."))
        tok = _first_token(kw)
        if system == escalation.SYSTEM:
            if not _has_results(msgs):
                return _resp(_tool("prepare_escalation", {
                    "patient": tok, "concern": f"[[{tok}]] reports chest pain since morning",
                    "severity": "RED"}))
            return _resp(_text("Prepared."))
        assert system == worklist.SYSTEM
        if not _has_results(msgs):
            return _resp(_tool("prepare_log_call", {
                "patient": tok, "reached": True, "patient_feedback": "Chest pain since morning"}))
        return _resp(_text("Prepared."))
    claude(script)

    c = login("suresh")
    m = _ask(c, f"{enc.patient.full_name} says chest pain since morning, escalate and log "
                "the call")["message"]
    assert sorted(m["agents"]) == ["Escalation agent", "Worklist agent"]
    types = {a["id"]: a["type"] for a in m["actions"]}
    assert set(types.values()) == {"raise_escalation", "log_follow_up_call"}
    esc_id = next(k for k, v in types.items() if v == "raise_escalation")
    call_id = next(k for k, v in types.items() if v == "log_follow_up_call")
    esc_card = next(a for a in m["actions"] if a["id"] == esc_id)
    assert any(enc.patient.full_name in d for d in esc_card["details"])  # tokens restored

    r = c.post(f"/api/assistant/actions/{m['id']}", json={"decision": "confirm",
                                                           "action_id": esc_id})
    assert r.status_code == 200, r.text
    esc = db.query(Escalation).filter_by(encounter_id=enc.id).one()
    assert esc.severity.value == "RED" and enc.patient.full_name in esc.reported_concern
    assert not db.query(FollowUpRecord).filter_by(encounter_id=enc.id).count()  # still pending

    r = c.post(f"/api/assistant/actions/{m['id']}", json={"decision": "cancel",
                                                           "action_id": call_id})
    assert r.json()["message"]["text"].startswith("Cancelled")
    assert not db.query(FollowUpRecord).filter_by(encounter_id=enc.id).count()


def test_tools_refuse_patients_outside_scope(db):
    from app.db import ReadOnlySessionLocal
    from app.services.assistant_guard import Refs
    suresh = db.query(User).filter_by(username="suresh").one()
    other = _patient(db, coordinator="coordanita", department="Neurology")
    with ReadOnlySessionLocal() as ro:
        refs = Refs()
        tok = refs.token(ro.get(type(other), other.id))  # a token for an out-of-scope stay
        ctx = core.Ctx(suresh, ro, refs, deadline=10 ** 12)
        with pytest.raises(core.ToolError):
            ctx.encounter(tok)
        text, err = core.call_tool(ctx, escalation.TOOLS[1], {
            "patient": tok, "concern": "feels dizzy", "severity": "AMBER"})
        assert err and "not found" in text and not ctx.actions


def test_clinician_cannot_run_coordinator_actions(db):
    from app.services.agents import actions
    dr = db.query(User).filter_by(username="drravi").one()
    ok, text, _, _ = actions.execute(db, dr, {"type": "send_email_reminders", "label": "x",
                                             "payload": {"encounter_ids": [1]}})
    assert not ok and "isn't available" in text


def test_claude_outage_falls_back_to_rules(login, db, claude, monkeypatch):
    _patient(db)
    claude(lambda kw: (_ for _ in ()).throw(AssertionError("not called")))
    monkeypatch.setattr(core, "_create", lambda *a, **k: (_ for _ in ()).throw(
        core.AgentUnavailable("down")))
    m = _ask(login("suresh"), "Trigger follow-up reminders to my patients")["message"]
    assert "ai_unavailable_rules_used" in m["guardrails"]
    assert m["action"]["type"] == "send_follow_up_reminders"  # keyword rules still work


def test_status_lists_agents_by_role(login, claude):
    claude(lambda kw: None)
    s = login("suresh").get("/api/assistant/status").json()
    assert s["mode"] == "agents"
    assert s["agents"] == ["Outreach agent", "Worklist agent", "Escalation agent"]
    assert login("ravi").get("/api/assistant/status").json()["agents"] == ["Escalation agent"]
    assert login("leader").get("/api/assistant/status").json()["agents"] == []


def test_claude_without_credit_moves_the_request_to_groq(login, db, claude, monkeypatch):
    """No Claude credit -> the router hands the request to the Outreach agent on Groq."""
    _patient(db)
    claude(lambda kw: None)
    monkeypatch.setattr(get_settings(), "llm_provider", "groq")
    monkeypatch.setattr(get_settings(), "llm_api_key", "test-groq")
    monkeypatch.setattr(core, "_create", lambda *a, **k: (_ for _ in ()).throw(
        core.ClaudeUnusable("claude has no credit")))
    seen = []

    def groq(ctx, messages, tools):
        seen.append([t["function"]["name"] for t in tools])
        if len(seen) == 1:  # gpt-oss style: null for optional arguments
            args = {"purpose": "appointment_reminder", "band": None, "days_ahead": None}
            return {"message": {"content": None, "tool_calls": [{"id": "c1", "function": {
                "name": "prepare_email_reminders", "arguments": json.dumps(args)}}]}}
        return {"message": {"content": "**Ready**: press Confirm to email them."}}
    monkeypatch.setattr(core, "_groq_create", groq)
    m = _ask(login("suresh"), "Push reminders to all the current follow-up patients")["message"]
    assert m["agents"] == ["Outreach agent"]
    assert "prepare_email_reminders" in seen[0] and "outreach_agent" not in seen[0]
    assert m["actions"][0]["type"] == "send_email_reminders"
    assert "**" not in m["text"] and "Confirm" in m["text"]


def test_reminder_uses_the_follow_up_visit_scheduled_in_the_wizard(db):
    """Patients created through the app have no appointment record: the follow-up visit
    the coordinator scheduled in the discharge wizard is the appointment."""
    enc = _patient(db, appt_days=None)
    plan = CarePlan(encounter_id=enc.id, actions_json=[])
    db.add(plan)
    db.flush()
    visit = clock.now() + dt.timedelta(days=2)
    db.add(Intervention(plan_id=plan.id, encounter_id=enc.id,
                        intervention_type="follow_up_appointment",
                        description="Follow-up appointment within 7 days",
                        status=InterventionStatus.ASSIGNED, due_at=visit + dt.timedelta(days=1),
                        scheduled_for=visit))
    db.commit()
    suresh = db.query(User).filter_by(username="suresh").one()
    b = patient_email.build(db, suresh, "appointment_reminder")
    c = next(c for c in b.eligible if c.enc.id == enc.id)
    assert patient_email.when_text(c.appointment.starts_at) == patient_email.when_text(visit)
    assert patient_email.when_text(visit)[0] in c.text
