import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, errorText, post, useApi } from "../api";
import { Empty, Field, Loading, PageHeader, Section, useToast } from "../components/ui";
import { ICD9, Icd9Input, onIcd9Use, type Slot } from "../components/icd9";
import { AbhaPanel, type AbhaCounts, type AbhaProfile } from "../components/AbhaPanel";
import { date } from "../format";
import { ReadmitDialog } from "../components/Readmit";
import type { Department, EncounterSummary, StaffOption } from "../types";

const AGE_BANDS = Array.from({ length: 10 }, (_, i) => `[${i * 10}-${i * 10 + 10})`);
const ADMISSION_TYPES: [number, string][] = [[1, "Emergency"], [2, "Urgent"], [3, "Elective"], [7, "Trauma centre"], [5, "Not available"]];
const ADMISSION_SOURCES: [number, string][] = [
  [7, "Emergency room"], [1, "Physician referral"], [2, "Clinic referral"],
  [4, "Transfer from another hospital"], [6, "Transfer from another facility"], [5, "Transfer from nursing facility"], [9, "Not available"],
];
const COMMON_DX: [string, string][] = [
  ["428", "Heart failure"], ["414", "Coronary artery disease"], ["410", "Heart attack"], ["427", "Arrhythmia"],
  ["486", "Pneumonia"], ["491", "COPD"], ["250.02", "Diabetes (uncontrolled)"], ["434", "Stroke"],
  ["584", "Acute kidney failure"], ["682", "Cellulitis"],
];
const LANGS: [string, string][] = [["en", "English"], ["hi", "Hindi"], ["ta", "Tamil"], ["te", "Telugu"], ["mr", "Marathi"], ["bn", "Bengali"], ["kn", "Kannada"], ["ml", "Malayalam"], ["gu", "Gujarati"], ["es", "Spanish"]];
const AADHAAR = /^[2-9]\d{11}$/;

interface Identity {
  match: "existing" | "new" | "conflict" | "invalid";
  message?: string;
  next_mrn?: string;
  aadhaar_last4?: string;
  patient?: { id: number; mrn: string; full_name: string; sex: string | null; age_band: string | null; phone_e164: string | null; preferred_language: string; aadhaar_last4: string | null };
  currently_admitted?: string | null;
  open_encounter_code?: string | null;
  last_discharge?: { encounter_id: number; encounter_code: string; discharged_at: string; days_ago: number; department_id: number; department: string; attending_id: number | null; attending: string | null; coordinator_id: number | null; number_inpatient: number | null } | null;
  within_30_days?: boolean;
}
interface Beds { automatic: boolean; bed_count: number | null; free_count: number; occupied_count: number; next: { ward: string; bed: string } | null; free: { ward: string; bed: string }[] }

interface Form {
  full_name: string; aadhaar: string; gender: string; age: string; phone_e164: string; email: string; email_consent: boolean; preferred_language: string;
  department_id: string; ward: string; bed_number: string; attending_clinician_id: string; assigned_coordinator_id: string;
  admission_type_id: string; admission_source_id: string;
  number_outpatient: string; number_emergency: string; number_inpatient: string;
  diag_1: string; diag_2: string; diag_3: string; A1Cresult: string; max_glu_serum: string;
  change: string; diabetesMed: string; insulin: string; is_synthetic: boolean;
}
const EMPTY: Form = {
  full_name: "", aadhaar: "", gender: "", age: "", phone_e164: "", email: "", email_consent: false, preferred_language: "en",
  department_id: "", ward: "", bed_number: "", attending_clinician_id: "", assigned_coordinator_id: "",
  admission_type_id: "1", admission_source_id: "7",
  number_outpatient: "0", number_emergency: "0", number_inpatient: "0",
  diag_1: "", diag_2: "", diag_3: "", A1Cresult: "", max_glu_serum: "",
  change: "No", diabetesMed: "Yes", insulin: "No", is_synthetic: true,
};
// Only what is known at admission. Length of stay and the number of diagnoses are worked out
// when the doctor evaluates; "this stay" lab, procedure and medicine counts are not asked here.
const NUMBERS: [keyof Form, string, number, number, "inpatient" | "emergency" | "outpatient"][] = [
  ["number_inpatient", "Inpatient stays, past year", 0, 30, "inpatient"],
  ["number_emergency", "Emergency visits, past year", 0, 50, "emergency"],
  ["number_outpatient", "Outpatient visits, past year", 0, 50, "outpatient"],
];
const digits = (s: string) => s.replace(/[\s-]/g, "");
const fmtAadhaar = (s: string) => digits(s).slice(0, 12).replace(/(\d{4})(?=\d)/g, "$1 ");

/** Front Desk: name + Aadhaar identify the patient automatically; bed comes from vacancies. */
export function NewAdmissionPage() {
  const nav = useNavigate();
  const toast = useToast();
  const depts = useApi<Department[]>("/api/departments");
  const [f, setF] = useState<Form>(EMPTY);
  const [who, setWho] = useState<Identity | null>(null);
  const [readmitting, setReadmitting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [beds, setBeds] = useState<Beds | null>(null);
  const [doctors, setDoctors] = useState<StaffOption[]>([]);
  const [coords, setCoords] = useState<StaffOption[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [abha, setAbha] = useState<AbhaProfile | null>(null);
  const [history, setHistory] = useState<AbhaCounts | null>(null);
  const set = (k: keyof Form, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  // ABHA history fills the past-year counts (never lowers what the hospital already knows)
  function applyHistory(c: AbhaCounts | null) {
    setHistory(c);
    if (!c) return;
    setF((x) => ({
      ...x,
      number_inpatient: String(Math.max(Number(x.number_inpatient) || 0, c.inpatient)),
      number_emergency: String(Math.max(Number(x.number_emergency) || 0, c.emergency)),
      number_outpatient: String(Math.max(Number(x.number_outpatient) || 0, c.outpatient)),
    }));
  }
  const active = (depts.data ?? []).filter((d) => d.is_active);
  const existing = who?.match === "existing";
  const aadhaarOk = AADHAAR.test(digits(f.aadhaar));

  // Automatic returning-patient check: full name + Aadhaar together (no manual search)
  useEffect(() => {
    setWho(null);
    if (f.full_name.trim().length < 2 || !aadhaarOk) return;
    const t = setTimeout(async () => {
      setChecking(true);
      try {
        const r = await post<Identity>("/api/admissions/identify", { full_name: f.full_name, aadhaar: digits(f.aadhaar) });
        setWho(r);
        if (r.match === "existing" && r.patient) {
          const p = r.patient;
          const ld = r.last_discharge;
          setF((x) => ({
            ...x, gender: p.sex ?? x.gender, age: p.age_band ?? x.age, phone_e164: p.phone_e164 ?? x.phone_e164,
            preferred_language: p.preferred_language,
            ...(ld ? { department_id: String(ld.department_id), attending_clinician_id: ld.attending_id ? String(ld.attending_id) : "",
                       assigned_coordinator_id: ld.coordinator_id ? String(ld.coordinator_id) : "",
                       number_inpatient: String((ld.number_inpatient ?? 0) + 1) } : {}),
          }));
        }
      } catch (e) {
        setErr(errorText(e));
      } finally {
        setChecking(false);
      }
    }, 450);
    return () => clearTimeout(t);
  }, [f.full_name, f.aadhaar]); // eslint-disable-line react-hooks/exhaustive-deps

  // Staff and vacant beds for the chosen department
  useEffect(() => {
    setBeds(null);
    if (!f.department_id) return;
    const q = `department_id=${f.department_id}`;
    api<StaffOption[]>(`/api/staff?role=clinician&${q}`).then(setDoctors).catch(() => setDoctors([]));
    api<StaffOption[]>(`/api/staff?role=coordinator&${q}`).then(setCoords).catch(() => setCoords([]));
    api<Beds>(`/api/departments/${f.department_id}/beds`).then((b) => {
      setBeds(b);
      if (b.automatic) setF((x) => ({ ...x, ward: b.next?.ward ?? "", bed_number: b.next?.bed ?? "" }));
    }).catch(() => setBeds(null));
  }, [f.department_id]);

  // Codes chosen in the ICD-9 finder panel fill the matching field
  useEffect(() => onIcd9Use((code: string, slot: Slot) => setF((x) => ({ ...x, [slot]: code }))), []);

  const d1 = f.diag_1.trim(), d2 = f.diag_2.trim(), d3 = f.diag_3.trim();
  const dup2 = d2 && d2 === d1 ? "primary" : null;
  const dup3 = d3 && d3 === d1 ? "primary" : d3 && d3 === d2 ? "secondary" : null;
  const automatic = !!beds?.automatic;

  const problems: string[] = [];
  if (f.full_name.trim().length < 2) problems.push("patient name");
  if (!aadhaarOk) problems.push("12-digit Aadhaar number");
  if (who?.match === "conflict") problems.push("a name and Aadhaar number that match");
  if (!f.gender) problems.push("sex");
  if (!f.age) problems.push("age band");
  if (!f.department_id) problems.push("department");
  if (automatic && !beds?.free_count) problems.push("a department with a free bed");
  if (!f.attending_clinician_id) problems.push("attending doctor");
  if (!ICD9.test(d1)) problems.push("primary diagnosis (ICD-9 code)");
  if ((d2 && !ICD9.test(d2)) || (d3 && !ICD9.test(d3))) problems.push("valid secondary/third codes");
  if (dup2 || dup3) problems.push("different codes for each diagnosis");
  if (who?.currently_admitted) problems.push("discharge of the current stay first");
  const sameName = (a: string, b: string) => a.toLowerCase().replace(/\./g, " ").split(/\s+/).filter(Boolean).join(" ") === b.toLowerCase().replace(/\./g, " ").split(/\s+/).filter(Boolean).join(" ");
  if (abha && !sameName(abha.full_name, f.full_name)) problems.push("an ABHA whose name matches the patient");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (problems.length) return;
    setBusy(true);
    setErr(null);
    const num = (k: keyof Form) => Number(f[k]);
    try {
      const r = await post<EncounterSummary & { readmission: boolean }>("/api/encounters", {
        mrn: null, full_name: f.full_name, aadhaar: digits(f.aadhaar), gender: f.gender, age: f.age,
        phone_e164: f.phone_e164.trim() || null, preferred_language: f.preferred_language,
        email: f.email.trim() || null, email_consent: !!f.email.trim() && f.email_consent,
        department_id: num("department_id"), ward: null, bed_number: null,
        attending_clinician_id: num("attending_clinician_id"),
        assigned_coordinator_id: f.assigned_coordinator_id ? num("assigned_coordinator_id") : null,
        admission_type_id: num("admission_type_id"), admission_source_id: num("admission_source_id"),
        abha_profile_id: abha?.id ?? null,
        number_outpatient: num("number_outpatient"), number_emergency: num("number_emergency"), number_inpatient: num("number_inpatient"),
        diag_1: d1, diag_2: d2 || null, diag_3: d3 || null,
        A1Cresult: f.A1Cresult, max_glu_serum: f.max_glu_serum, change: f.change, diabetesMed: f.diabetesMed, insulin: f.insulin,
        is_synthetic: f.is_synthetic,
      });
      toast("ok", `${r.readmission ? "30-day readmission " : ""}${r.encounter_code} admitted to ${[r.ward, r.bed_number && `bed ${r.bed_number}`].filter(Boolean).join(", ") || r.department.name} and assigned to ${r.attending}.${r.readmission ? " Flagged high priority." : ""}`);
      nav(`/patients/${r.id}`);
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  }

  if (depts.loading && !depts.data) return <Loading />;
  if (!active.length) {
    return (
      <>
        <PageHeader title="Admit patient" />
        <Empty title="No departments yet">Ask an administrator to add departments first.</Empty>
      </>
    );
  }

  return (
    <>
      <PageHeader title="Admit patient" subtitle="Enter the patient's full name and Aadhaar number: the system finds a returning patient automatically or registers a new one. Ward and bed are assigned from live vacancies." />
      <form onSubmit={submit} noValidate>
        <Section title="1. Patient identity" tour="fd-find">
          <div className="grid-2">
            <Field label="Full name (as on Aadhaar)"><input value={f.full_name} onChange={(e) => set("full_name", e.target.value)} autoComplete="off" placeholder="e.g. Lakshmi Iyer" /></Field>
            <Field label="Aadhaar number" hint="12 digits. Used only to match records: the full number is never stored."
                   error={f.aadhaar && digits(f.aadhaar).length >= 12 && !aadhaarOk ? "Aadhaar has 12 digits and never starts with 0 or 1" : null}>
              <input value={fmtAadhaar(f.aadhaar)} onChange={(e) => set("aadhaar", digits(e.target.value).replace(/\D/g, "").slice(0, 12))}
                     inputMode="numeric" autoComplete="off" placeholder="XXXX XXXX XXXX" />
            </Field>
          </div>
          <div aria-live="polite">
            {checking && <p className="muted">Checking existing records…</p>}
            {who?.match === "new" && <p className="notice">New patient: will be registered as <strong>{who.next_mrn}</strong> (Aadhaar XXXX XXXX {who.aadhaar_last4}).</p>}
            {who?.match === "conflict" && <p className="notice alert" role="alert"><strong>Name and Aadhaar do not match.</strong> {who.message}</p>}
            {existing && who.patient && !who.within_30_days && !who.currently_admitted && (
              <p className="notice">Returning patient <strong>{who.patient.mrn}</strong> (Aadhaar XXXX XXXX {who.patient.aadhaar_last4}): details filled from their record.
                {who.last_discharge ? ` Last discharged ${date(who.last_discharge.discharged_at)} (${who.last_discharge.days_ago} days ago).` : ""}</p>
            )}
            {who?.currently_admitted && <p className="notice alert">{who.patient?.full_name} ({who.patient?.mrn}) is already admitted ({who.open_encounter_code}). Discharge that stay before opening a new one.</p>}
            {who?.within_30_days && who.last_discharge && (
              <div className="notice alert" role="alert" data-tour="fd-readmit-alert">
                <strong>30-day readmission: {who.patient?.mrn}.</strong> Discharged {who.last_discharge.days_ago} days ago from {who.last_discharge.encounter_code} ({who.last_discharge.department}).
                Admitting now will close that stay as <strong>readmitted within 30 days</strong>, count one more prior inpatient stay, and flag this patient <strong>high priority</strong> for the doctor.
                <div className="row" style={{ marginTop: 8 }}>
                  <button type="button" className="btn primary small" onClick={() => setReadmitting(true)}>Readmit with previous details (one click)</button>
                  <span className="muted">Doctor, coordinator and bed are assigned automatically. Or fill in the form below to change details.</span>
                </div>
              </div>
            )}
            {readmitting && who?.last_discharge && (
              <ReadmitDialog encounterId={who.last_discharge.encounter_id} patientName={who.patient?.full_name ?? "patient"}
                             open onClose={() => setReadmitting(false)} />
            )}
          </div>
          <div className="grid-2" style={{ marginTop: 12 }}>
            <Field label="Sex">
              <select value={f.gender} disabled={existing} onChange={(e) => set("gender", e.target.value)}>
                <option value="">Choose…</option><option>Female</option><option>Male</option>
              </select>
            </Field>
            <Field label="Age band">
              <select value={f.age} onChange={(e) => set("age", e.target.value)}>
                <option value="">Choose…</option>{AGE_BANDS.map((a) => <option key={a} value={a}>{a.replace("[", "").replace(")", "")} years</option>)}
              </select>
            </Field>
            <Field label="Phone (for reminders)"><input type="tel" value={f.phone_e164} onChange={(e) => set("phone_e164", e.target.value)} placeholder="+91…" /></Field>
            <Field label="Email (for reminders)"><input type="email" value={f.email} onChange={(e) => set("email", e.target.value)} placeholder="name@example.com" /></Field>
            {f.email.trim() && <label className="check"><input type="checkbox" checked={f.email_consent} onChange={(e) => set("email_consent", e.target.checked)} /> Patient agrees to appointment reminders by email</label>}
            <Field label="Preferred language for discharge notes">
              <select value={f.preferred_language} onChange={(e) => set("preferred_language", e.target.value)}>
                {LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </Field>
          </div>
          {!existing && <label className="check"><input type="checkbox" checked={f.is_synthetic} onChange={(e) => set("is_synthetic", e.target.checked)} /> Test / synthetic patient (keep ticked: this prototype must not hold real patient data)</label>}
          <AbhaPanel fullName={f.full_name} aadhaar={digits(f.aadhaar)} aadhaarOk={aadhaarOk} gender={f.gender} age={f.age}
                     phone={f.phone_e164} onProfile={setAbha} onHistory={applyHistory} />
        </Section>

        <div className="grid-2">
          <Section title="2. Stay and routing" tour="fd-routing">
            <Field label="Department">
              <select value={f.department_id} onChange={(e) => setF((x) => ({ ...x, department_id: e.target.value, attending_clinician_id: "", assigned_coordinator_id: "", ward: "", bed_number: "" }))}>
                <option value="">Choose…</option>{active.map((d) => <option key={d.id} value={d.id}>{d.name}{d.bed_count != null ? ` (${Math.max(0, d.bed_count - d.occupied_beds)} beds free)` : ` (${d.occupied_beds} admitted)`}</option>)}
              </select>
            </Field>
            {f.department_id && beds && (
              automatic && !beds.free_count ? (
                <p className="notice alert">
                  No free beds in this department ({beds.bed_count} of {beds.bed_count} occupied). Choose another department or wait for a discharge.
                </p>
              ) : beds.next ? (
                <div className="notice" role="status">
                  <strong>Automatic ward &amp; bed allocation:</strong>{" "}
                  <span>{beds.next.ward} · Bed {beds.next.bed}</span>
                  <div className="text-xs opacity-80 mt-0.5">
                    {automatic
                      ? `${beds.free_count} of ${beds.bed_count} beds available — assigned automatically from live vacancies.`
                      : `${beds.occupied_count} patients currently admitted — ward & bed assigned automatically by occupancy.`}
                  </div>
                </div>
              ) : null
            )}
            <Field label="Attending doctor (required)" hint={f.department_id && !doctors.length ? "No doctors in this department yet: ask Admin to create one." : "The patient appears in this doctor's queue."}>
              <select value={f.attending_clinician_id} disabled={!f.department_id} onChange={(e) => set("attending_clinician_id", e.target.value)}>
                <option value="">Choose…</option>{doctors.map((d) => <option key={d.id} value={d.id}>{d.full_name} · {d.department}</option>)}
              </select>
            </Field>
            <Field label="Care coordinator (handles discharge checklist and follow-up)">
              <select value={f.assigned_coordinator_id} disabled={!f.department_id} onChange={(e) => set("assigned_coordinator_id", e.target.value)}>
                <option value="">Assign later</option>{coords.map((d) => <option key={d.id} value={d.id}>{d.full_name} · {d.department}</option>)}
              </select>
            </Field>
            <div className="grid-2" style={{ gap: 12 }}>
              <Field label="Admission type">
                <select value={f.admission_type_id} onChange={(e) => set("admission_type_id", e.target.value)}>
                  {ADMISSION_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </Field>
              <Field label="Admitted from">
                <select value={f.admission_source_id} onChange={(e) => set("admission_source_id", e.target.value)}>
                  {ADMISSION_SOURCES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </Field>
            </div>
          </Section>

          <Section title="3. Clinical data for the model">
            <Icd9Input label="Primary diagnosis (ICD-9 code)" required value={f.diag_1} onChange={(v) => set("diag_1", v)} />
            <div className="chip-row" style={{ marginBottom: 12 }}>
              {COMMON_DX.map(([code, label]) => (
                <button type="button" key={code} className="chip" aria-pressed={f.diag_1 === code} onClick={() => set("diag_1", code)}>{code} {label}</button>
              ))}
            </div>
            <div className="grid-2" style={{ gap: 12 }}>
              <Icd9Input label="Secondary diagnosis" value={f.diag_2} onChange={(v) => set("diag_2", v)} duplicateOf={dup2} />
              <Icd9Input label="Third diagnosis" value={f.diag_3} onChange={(v) => set("diag_3", v)} duplicateOf={dup3} />
              {NUMBERS.map(([k, label, min, max, key]) => (
                <Field key={k} label={label} hint={history && history.records > 0 ? `ABHA records: ${history[key]}` : undefined}>
                  <input type="number" min={min} max={max} value={f[k] as string} onChange={(e) => set(k, e.target.value)} />
                </Field>
              ))}
              <Field label="HbA1c result">
                <select value={f.A1Cresult} onChange={(e) => set("A1Cresult", e.target.value)}>
                  <option value="">Not measured</option><option value="Norm">Normal</option><option value=">7">Above 7%</option><option value=">8">Above 8%</option>
                </select>
              </Field>
              <Field label="Serum glucose">
                <select value={f.max_glu_serum} onChange={(e) => set("max_glu_serum", e.target.value)}>
                  <option value="">Not measured</option><option value="Norm">Normal</option><option value=">200">Above 200</option><option value=">300">Above 300</option>
                </select>
              </Field>
              <Field label="Diabetes medicine changed?">
                <select value={f.change} onChange={(e) => set("change", e.target.value)}><option value="No">No</option><option value="Ch">Yes, changed</option></select>
              </Field>
              <Field label="On diabetes medicine?">
                <select value={f.diabetesMed} onChange={(e) => set("diabetesMed", e.target.value)}><option value="Yes">Yes</option><option value="No">No</option></select>
              </Field>
              <Field label="Insulin dose">
                <select value={f.insulin} onChange={(e) => set("insulin", e.target.value)}>
                  <option value="No">Not on insulin</option><option value="Steady">Steady</option><option value="Up">Increased</option><option value="Down">Decreased</option>
                </select>
              </Field>
            </div>
            <p className="muted">Type a code or a disease name (for example "fever" or "heart attack") in a diagnosis box and pick the code from the list. Length of stay and the number of diagnoses are worked out when the doctor evaluates. Lab reports and clinical notes are uploaded by the care coordinator after admission.</p>
          </Section>
        </div>
        <div className="card row" style={{ position: "sticky", bottom: 0, marginTop: 8 }}>
          {problems.length ? <span className="muted">Still needed: {problems.join(", ")}</span> : <span className="success-text">{who?.within_30_days ? "Ready to admit as a 30-day readmission" : existing ? `Ready to admit returning patient ${who.patient?.mrn}` : "Ready to admit new patient"}</span>}
          <span className="spacer" />
          {err && <span className="error-text" role="alert">{err}</span>}
          <Link className="btn" to="/front-desk">Cancel</Link>
          <button className="btn primary" type="submit" disabled={busy || problems.length > 0}>{busy ? "Admitting…" : who?.within_30_days ? "Admit as readmission" : "Admit patient"}</button>
        </div>
      </form>
    </>
  );
}
