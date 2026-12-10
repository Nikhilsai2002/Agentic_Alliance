import { useEffect, useState } from "react";
import { api, errorText, post } from "../api";

export interface AbhaProfile {
  id: number; abha_number: string; abha_address: string | null; full_name: string; gender: string | null;
  year_of_birth: number | null; mobile: string | null; source: "linked" | "created"; kyc_verified: boolean;
}
export interface AbhaCounts {
  window_months: number; inpatient: number; emergency: number; outpatient: number;
  records: number; facilities: number; conditions_count: number;
}
interface Consent { id: number; status: string; summary: AbhaCounts | null; expires_at: string; hi_types: string[] }
interface Otp { txn_id: string; sent_to: string; demo_otp?: string }
interface Status {
  mode: string; label: string; history_months: number; consent_days: number;
  purpose: { code: string; text: string }; hi_types: string[];
  create_consent: { version: string; statements: string[] };
  demo_accounts: { abha_number: string; abha_address: string; full_name: string }[];
}

const HI_LABEL: Record<string, string> = {
  DischargeSummary: "discharge summaries", OPConsultation: "OPD and emergency visits",
  DiagnosticReport: "lab reports", Prescription: "prescriptions",
};
const norm = (s: string) => s.toLowerCase().replace(/\./g, " ").split(/\s+/).filter(Boolean).join(" ");

/** ABHA on the admission form: link an existing ABHA or create one (Aadhaar OTP), then fetch
 *  the past year's records with the patient's consent. The counts feed the risk model. */
export function AbhaPanel({ fullName, aadhaar, aadhaarOk, gender, age, phone, onProfile, onHistory }: {
  fullName: string; aadhaar: string; aadhaarOk: boolean; gender: string; age: string; phone: string;
  onProfile: (p: AbhaProfile | null) => void; onHistory: (c: AbhaCounts | null) => void;
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [mode, setMode] = useState<"none" | "link" | "create">("none");
  const [abhaId, setAbhaId] = useState("");
  const [agreed, setAgreed] = useState(false);
  const fromPhone = (p: string) => p.replace(/^\+91/, "").replace(/\D/g, "").slice(-10);
  const [mobile, setMobile] = useState(fromPhone(phone));
  // Follows the patient's mobile as it is typed, until staff edit the ABHA mobile themselves
  const [mobileEdited, setMobileEdited] = useState(false);
  const [otp, setOtp] = useState<Otp | null>(null);
  const [code, setCode] = useState("");
  const [profile, setProfile] = useState<AbhaProfile | null>(null);
  const [existed, setExisted] = useState(false);
  const [consent, setConsent] = useState<Consent | null>(null);
  const [approval, setApproval] = useState<Otp | null>(null);
  const [approvalCode, setApprovalCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { api<Status>("/api/abha/status").then(setStatus).catch(() => setStatus(null)); }, []);
  useEffect(() => { if (!mobileEdited) setMobile(fromPhone(phone)); }, [phone, mobileEdited]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErr(null);
    try { await fn(); } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  }
  function reset() {
    setMode("none"); setOtp(null); setCode(""); setProfile(null); setConsent(null); setApproval(null);
    setApprovalCode(""); setAgreed(false); setExisted(false); setErr(null);
    onProfile(null); onHistory(null);
  }
  const verified = (p: AbhaProfile, already: boolean) => {
    setProfile(p); setExisted(already); setOtp(null); setCode(""); onProfile(p);
  };

  const sendLinkOtp = () => run(async () => setOtp(await post<Otp>("/api/abha/link/start", { abha_id: abhaId })));
  const verifyLink = () => run(async () => {
    const r = await post<{ profile: AbhaProfile }>("/api/abha/link/verify", { txn_id: otp!.txn_id, otp: code });
    verified(r.profile, true);
  });
  const sendAadhaarOtp = () => run(async () => setOtp(await post<Otp>("/api/abha/create/start", {
    aadhaar, full_name: fullName, gender: gender || null, age_band: age || null,
    consent_version: status!.create_consent.version,
  })));
  const createAbha = () => run(async () => {
    const r = await post<{ profile: AbhaProfile; already_existed: boolean }>("/api/abha/create/verify", { txn_id: otp!.txn_id, otp: code, mobile });
    verified(r.profile, r.already_existed);
  });
  const requestRecords = () => run(async () => {
    const r = await post<{ consent: Consent; approval: Otp }>(`/api/abha/profiles/${profile!.id}/consents`);
    setConsent(r.consent); setApproval(r.approval); setApprovalCode("");
  });
  const decide = (decision: "approve" | "deny") => run(async () => {
    const r = await post<{ consent: Consent }>(`/api/abha/consents/${consent!.id}/decision`,
      decision === "approve" ? { decision, txn_id: approval!.txn_id, otp: approvalCode } : { decision });
    setConsent(r.consent); setApproval(null);
    onHistory(r.consent.status === "GRANTED" ? r.consent.summary : null);
  });

  if (!status) return null;
  const sim = status.mode === "simulator";
  const nameMismatch = profile && fullName.trim() && norm(profile.full_name) !== norm(fullName);
  const demoOtp = (o: Otp | null) => o?.demo_otp && (
    <span className="abha-demo" role="note">Simulator OTP: <strong className="mono">{o.demo_otp}</strong> · in live ABDM this goes to the {o.sent_to}</span>
  );
  const otpInput = (value: string, set: (v: string) => void, label: string) => (
    <input className="abha-otp" value={value} onChange={(e) => set(e.target.value.replace(/\D/g, "").slice(0, 6))}
           inputMode="numeric" autoComplete="one-time-code" placeholder="••••••" aria-label={label} />
  );

  return (
    <div className="abha-box" data-tour="fd-abha">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h3>ABHA · Ayushman Bharat Health Account</h3>
        <span className={`chip-status ${sim ? "info" : "ok"}`}>{status.label}</span>
      </div>

      {!profile && mode === "none" && (
        <>
          <p className="muted" style={{ margin: "6px 0 8px" }}>
            Link the patient's ABHA to fetch their records from other hospitals (with their consent). Past-year visits then feed the readmission risk model.
          </p>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn" onClick={() => setMode("link")}>Patient has an ABHA</button>
            <button type="button" className="btn" onClick={() => setMode("create")} disabled={!aadhaarOk || fullName.trim().length < 2}
                    title={!aadhaarOk ? "Enter the patient's name and Aadhaar number first" : undefined}>Create ABHA for patient</button>
            {(!aadhaarOk || fullName.trim().length < 2) && <small className="muted">Enter name and Aadhaar above to create an ABHA.</small>}
          </div>
        </>
      )}

      {!profile && mode === "link" && (
        <div style={{ marginTop: 8 }}>
          <div className="row" style={{ gap: 8, alignItems: "flex-end" }}>
            <label className="field" style={{ flex: "1 1 260px", marginBottom: 0 }}>
              <span>ABHA number or ABHA address</span>
              <input value={abhaId} onChange={(e) => { setAbhaId(e.target.value); setOtp(null); }} placeholder="91-1234-5678-9012 or name@abdm" autoComplete="off" />
            </label>
            {!otp && <button type="button" className="btn primary" disabled={busy || abhaId.trim().length < 3} onClick={sendLinkOtp}>{busy ? "Sending…" : "Send OTP"}</button>}
          </div>
          {sim && !otp && status.demo_accounts.length > 0 && (
            <div className="chip-row" style={{ marginTop: 8 }}>
              <small className="muted">Demo ABHA:</small>
              {status.demo_accounts.map((a) => (
                <button key={a.abha_number} type="button" className="chip" onClick={() => setAbhaId(a.abha_number)}>{a.full_name} · {a.abha_number}</button>
              ))}
            </div>
          )}
          {otp && (
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <span>OTP sent to the {otp.sent_to}.</span>
              {otpInput(code, setCode, "ABHA OTP")}
              <button type="button" className="btn primary" disabled={busy || code.length !== 6} onClick={verifyLink}>Verify</button>
              <button type="button" className="btn small ghost" onClick={() => { setOtp(null); setCode(""); }}>Resend</button>
              {demoOtp(otp)}
            </div>
          )}
          <button type="button" className="btn small ghost" style={{ marginTop: 6 }} onClick={reset}>Cancel</button>
        </div>
      )}

      {!profile && mode === "create" && (
        <div style={{ marginTop: 8 }}>
          <p style={{ margin: "4px 0" }}><strong>Read these to the patient</strong> and continue only if they agree:</p>
          <ol className="abha-declare">{status.create_consent.statements.map((s) => <li key={s}>{s}</li>)}</ol>
          <label className="check"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> The patient has heard these statements and agrees to create an ABHA.</label>
          {!otp ? (
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <button type="button" className="btn primary" disabled={!agreed || busy} onClick={sendAadhaarOtp}>{busy ? "Sending…" : "Send Aadhaar OTP"}</button>
              <small className="muted">The OTP goes to the mobile linked to Aadhaar XXXX XXXX {aadhaar.slice(-4)}.</small>
            </div>
          ) : null}
          {sim && !otp && (
            <p className="abha-demo" role="note" style={{ marginTop: 8 }}>
              Simulator: Aadhaar 2345 6789 0123, 3456 7890 1234, 4567 8901 2345 and 5678 9012 3456 already belong to the demo ABHA accounts. For a new patient, use any other 12-digit number starting 2 to 9.
            </p>
          )}
          {otp && (
            <div className="grid-2" style={{ gap: 8, marginTop: 8, alignItems: "end" }}>
              <label className="field" style={{ marginBottom: 0 }}><span>Aadhaar OTP</span>{otpInput(code, setCode, "Aadhaar OTP")}</label>
              <label className="field" style={{ marginBottom: 0 }}><span>Mobile for ABHA messages</span>
                <input type="tel" inputMode="numeric" maxLength={10} value={mobile} placeholder="10-digit mobile"
                       onChange={(e) => { setMobileEdited(true); setMobile(e.target.value.replace(/\D/g, "").slice(0, 10)); }} />
              </label>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn primary" disabled={busy || code.length !== 6 || mobile.replace(/\D/g, "").length < 10} onClick={createAbha}>{busy ? "Creating…" : "Create ABHA"}</button>
                {demoOtp(otp)}
              </div>
            </div>
          )}
          <button type="button" className="btn small ghost" style={{ marginTop: 6 }} onClick={reset}>Cancel</button>
        </div>
      )}

      {profile && (
        <div style={{ marginTop: 8 }}>
          <p className="notice" role="status" style={{ margin: 0 }}>
            <strong>{existed && profile.source === "created" ? "Existing ABHA found" : profile.source === "created" ? "ABHA created" : "ABHA verified"}:</strong>{" "}
            <span className="mono">{profile.abha_number}</span>{profile.abha_address && <> · {profile.abha_address}</>} · {profile.full_name}
            {profile.gender && <> · {profile.gender}</>}{profile.year_of_birth && <> · born {profile.year_of_birth}</>}
            {profile.kyc_verified && <> · KYC verified</>}
            {existed && profile.source === "created" && <span className="muted"> (this Aadhaar already had an ABHA, so no second one was made)</span>}
          </p>
          {nameMismatch && <p className="notice alert" role="alert">The ABHA name ({profile.full_name}) differs from the name entered above. Admission will be refused until they match.</p>}

          {!consent && (
            <div style={{ marginTop: 10 }}>
              <p style={{ margin: "0 0 6px" }}>
                <strong>Fetch earlier records?</strong> A consent request goes to the patient: purpose <em>{status.purpose.text}</em>, {status.hi_types.map((t) => HI_LABEL[t] ?? t).join(", ")}, from the past {status.history_months} months.
                Valid {status.consent_days} days; the fetched records are erased after that.
              </p>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn primary" disabled={busy} onClick={requestRecords}>{busy ? "Requesting…" : "Request patient's consent"}</button>
                <button type="button" className="btn small ghost" onClick={reset}>Remove ABHA</button>
              </div>
            </div>
          )}

          {consent?.status === "REQUESTED" && approval && (
            <div className="row" style={{ gap: 8, marginTop: 10 }}>
              <span>Waiting for the patient to approve in their ABHA app. Approval code:</span>
              {otpInput(approvalCode, setApprovalCode, "Consent approval code")}
              <button type="button" className="btn primary" disabled={busy || approvalCode.length !== 6} onClick={() => decide("approve")}>Patient approved</button>
              <button type="button" className="btn" disabled={busy} onClick={() => decide("deny")}>Patient declined</button>
              {demoOtp(approval)}
            </div>
          )}

          {consent?.status === "DENIED" && (
            <p className="notice warn" style={{ marginTop: 10 }}>The patient declined. No records were fetched; enter past-year visits by hand. <button type="button" className="btn small" onClick={() => setConsent(null)}>Ask again</button></p>
          )}

          {consent?.status === "GRANTED" && consent.summary && (
            <div style={{ marginTop: 10 }}>
              <strong>Records from the past {consent.summary.window_months} months</strong>
              <div className="abha-counts">
                <div><b>{consent.summary.inpatient}</b><span>inpatient stays</span></div>
                <div><b>{consent.summary.emergency}</b><span>emergency visits</span></div>
                <div><b>{consent.summary.outpatient}</b><span>outpatient visits</span></div>
                <div><b>{consent.summary.records}</b><span>records from {consent.summary.facilities} facilities</span></div>
              </div>
              <p className="muted" style={{ margin: 0 }}>
                {consent.summary.records ? "Past-year visit counts below are filled from these records (the larger of the hospital's and ABHA's count is used). " : "No records are linked to this ABHA yet. "}
                Diagnoses, medicines and lab results are visible to the doctor only.
              </p>
            </div>
          )}
        </div>
      )}

      {err && <p className="error-text" role="alert" style={{ marginTop: 8 }}>{err}</p>}
    </div>
  );
}
