"""Application settings. Secrets come only from environment variables (spec §10.4)."""
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", extra="ignore")

    # Core
    database_url: str = f"sqlite:///{(BACKEND_DIR / 'careguard_demo.db').as_posix()}"
    jwt_secret: str = "dev-only-change-me"
    cron_secret: str = "dev-cron-secret"
    # Key for Aadhaar fingerprints. Set once in production and never change it, or
    # returning patients will no longer match their earlier records.
    identity_pepper: str = "dev-identity-pepper"
    cors_origins: str = "http://localhost:5173"
    cookie_secure: bool = False  # true on HTTPS hosts

    # Behaviour
    demo_mode: bool = True
    channel_mode: str = "simulator"  # simulator | whatsapp_cloud | wa_me | telegram
    explainer: str = "path"  # path | shap
    band_mode: str = "percentile"  # percentile | fixed (PRD 0.70 / 0.40)

    # Messaging
    whatsapp_token: str = ""
    whatsapp_app_secret: str = ""
    whatsapp_verify_token: str = ""
    whatsapp_phone_number_id: str = ""
    whatsapp_api_version: str = ""
    telegram_bot_token: str = ""
    emergency_number: str = "112"
    emergency_text_en: str = (
        "If you have chest pain, severe breathlessness, fainting or confusion, "
        "call 112 now or go to the nearest emergency department. "
        "[Placeholder: configure to hospital-approved text]"
    )
    emergency_text_hi: str = (
        "अगर सीने में दर्द, बहुत ज़्यादा साँस फूलना, बेहोशी या उलझन हो, तो अभी 112 पर कॉल करें "
        "या नज़दीकी आपातकालीन विभाग जाएँ। [प्लेसहोल्डर: अस्पताल द्वारा स्वीकृत पाठ सेट करें]"
    )
    passport_base_url: str = "http://localhost:5173/p"
    require_reviewed_translations: bool = False

    # Email (account credentials). Hybrid:
    #   smtp   - email sign-in details (localhost: Gmail SMTP from defineservice3@gmail.com)
    #   manual - no email; the admin gives the temporary password (deployed: Render free blocks
    #            SMTP ports 465/587)
    #   console / memory - development and tests only
    email_mode: str = "manual"
    smtp_host: str = "smtp.gmail.com"
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""  # Gmail: a 16-character app password, never the account password
    mail_from: str = ""
    mail_from_name: str = "CareGuard AI"
    app_base_url: str = "http://localhost:5173"
    temp_password_hours: int = 72

    # Optional LLM (never in the safety path)
    llm_provider: str = ""  # groq | "" (off: rules-only drafting)
    llm_api_key: str = ""
    llm_model: str = "openai/gpt-oss-120b"
    llm_base_url: str = "https://api.groq.com/openai/v1"
    llm_timeout_seconds: float = 45.0
    # Staff assistant: its own (smaller, faster) model so chat never uses up the plan-drafting
    # model's per-minute token quota on the provider's free tier.
    assistant_model: str = "openai/gpt-oss-20b"
    # Two calls at most per question; kept well under the Vercel → Render proxy timeout
    assistant_timeout_seconds: float = 12.0
    # Claude: fallback provider used when Groq is unconfigured, rate-limited or failing
    anthropic_api_key: str = ""
    claude_model: str = "claude-opus-5-5"
    claude_effort: str = "low"  # drafting short JSON: speed over depth

    # Follow-up reminders (coordinator-triggered, WhatsApp)
    reminder_batch_max: int = 50  # patients per send
    reminder_daily_max: int = 200  # reminders per coordinator per day
    whatsapp_reminder_template: str = "follow_up_reminder"  # Meta-approved template name
    whatsapp_template_language: str = "en"

    # Patient email (Outreach agent). Delivery uses EMAIL_MODE/SMTP_* above.
    # Safety net for demos with synthetic addresses: when set, EVERY patient email is delivered
    # to this one inbox instead (the intended recipient is shown in the subject and body).
    patient_email_redirect: str = ""
    hospital_name: str = "CareGuard Hospital"
    clinic_phone: str = ""  # shown in patient emails ("call the clinic desk" when empty)

    # Multi-agent CareBot (Claude tool use). Needs ANTHROPIC_API_KEY and the assistant
    # feature switched on in Admin -> AI Governance; otherwise CareBot uses keyword rules.
    agents_enabled: bool = True
    agent_provider: str = "auto"  # auto: Claude first, Groq if Claude is unusable | claude | groq
    agent_effort: str = "low"  # low | medium | high: depth of planning vs. speed
    agent_timeout_seconds: float = 60.0  # per Claude call
    agent_deadline_seconds: float = 120.0  # whole request (all agents together)

    # ABHA (Ayushman Bharat Health Account, ABDM).
    #   simulator    - offline: OTPs are shown on screen, demo ABHA accounts and records;
    #                  nothing leaves the hospital
    #   abdm_sandbox - the NHA sandbox; needs ABDM_CLIENT_ID/ABDM_CLIENT_SECRET and an
    #                  HIU registration (not wired in this prototype)
    abha_mode: str = "simulator"
    abdm_client_id: str = ""
    abdm_client_secret: str = ""
    abha_history_months: int = 12  # records requested per consent (matches "past year")
    abha_consent_days: int = 30  # consent validity; fetched records are erased after it

    # Seed passwords (demo only)
    seed_admin_password: str = ""
    seed_clinician_password: str = ""
    seed_coordinator_password: str = ""
    seed_leader_password: str = ""

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
