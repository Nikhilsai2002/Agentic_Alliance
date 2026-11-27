import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, errorText, post, useApi } from "../api";
import { Empty, Field, Loading, PageHeader, Section, useToast } from "../components/ui";
import { date } from "../format";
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

interface Check {
  exists: boolean;
  patient?: { id: number; mrn: string; full_name: string; sex: string | null; age_band: string | null; phone_e164: string | null; preferred_language: string };
  currently_admitted?: string | null;
  open_encounter_code?: string | null;
  last_discharge?: { encounter_code: string; discharged_at: string; days_ago: number; department_id: number; department: string; attending_id: number | null; attending: string | null; coordinator_id: number | null; number_inpatient: number | null } | null;
  within_30_days?: boolean;
}

interface Form {
  mrn: string; full_name: string; gender: string; age: string; phone_e164: string; preferred_language: string;
  department_id: string; ward: string; bed_number: string; attending_clinician_id: string; assigned_coordinator_id: string;
  admission_type_id: string; admission_source_id: string; time_in_hospital: string;
  num_lab_procedures: string; num_procedures: string; num_medications: string; number_diagnoses: string;
  number_outpatient: string; number_emergency: string; number_inpatient: string;
  diag_1: string; diag_2: string; diag_3: string; A1Cresult: string; max_glu_serum: string;
  change: string; diabetesMed: string; insulin: string; is_synthetic: boolean;
}
const EMPTY: Form = {
  mrn: "", full_name: "", gender: "", age: "", phone_e164: "", preferred_language: "en",
  department_id: "", ward: "", bed_number: "", attending_clinician_id: "", assigned_coordinator_id: "",
  admission_type_id: "1", admission_source_id: "7", time_in_hospital: "4",
  num_lab_procedures: "40", num_procedures: "1", num_medications: "15", number_diagnoses: "7",
  number_outpatient: "0", number_emergency: "0", number_inpatient: "0",
  diag_1: "", diag_2: "", diag_3: "", A1Cresult: "", max_glu_serum: "",
  change: "No", diabetesMed: "Yes", insulin: "No", is_synthetic: true,
};
const NUMBERS: [keyof Form, string, number, number][] = [
  ["time_in_hospital", "Expected length of stay (days)", 1, 30],
  ["num_lab_procedures", "Lab tests this stay", 0, 200],
  ["num_procedures", "Procedures this stay", 0, 10],
  ["num_medications", "Medications this stay", 0, 100],
  ["number_diagnoses", "Number of diagnoses", 1, 20],
  ["number_inpatient", "Inpatient stays, past year", 0, 30],
  ["number_emergency", "Emergency visits, past year", 0, 50],
  ["number_outpatient", "Outpatient visits, past year", 0, 50],
];
const ICD9 = /^(V\d{2}(\.\d{1,2})?|E\d{3}(\.\d)?|\d{3}(\.\d{1,2})?)$/i;

/** Front Desk: register or find a patient, open an admission and route it to a doctor. */
export function NewAdmissionPage() {
  const nav = useNavigate();
  const toast = useToast();
  const depts = useApi<Department[]>("/api/departments");
  const [f, setF] = useState<Form>(EMPTY);
  const [suggested, setSuggested] = useState("");
  const [check, setCheck] = useState<Check | null>(null);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<Check[]>([]);
  const [doctors, setDoctors] = useState<StaffOption[]>([]);
  const [coords, setCoords] = useState<StaffOption[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof Form, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  const active = (depts.data ?? []).filter((d) => d.is_active);
  const existing = !!check?.exists;

  useEffect(() => {
    api<{ mrn: string }>("/api/admissions/next-mrn").then((r) => setSuggested(r.mrn)).catch(() => {});
  }, []);
  useEffect(() => {
    if (!f.department_id) return;
    const q = `department_id=${f.department_id}`;
    api<StaffOption[]>(`/api/staff?role=clinician&${q}`).then(setDoctors).catch(() => setDoctors([]));
    api<StaffOption[]>(`/api/staff?role=coordinator&${q}`).then(setCoords).catch(() => setCoords([]));
  }, [f.department_id]);

  async function lookup(mrn: string) {
    if (!mrn.trim()) {
      setCheck(null);
      return;
    }
    try {
      const c = await api<Check>(`/api/admissions/check?mrn=${encodeURIComponent(mrn.trim())}`);
      setCheck(c);
      if (c.exists && c.patient) {
        const p = c.patient;
        const ld = c.last_discharge;
        setF((x) => ({
          ...x, mrn: p.mrn, full_name: p.full_name, gender: p.sex ?? "", age: p.age_band ?? "",
          phone_e164: p.phone_e164 ?? "", preferred_language: p.preferred_language,
          ...(ld ? { department_id: String(ld.department_id), attending_clinician_id: ld.attending_id ? String(ld.attending_id) : "",
                     assigned_coordinator_id: ld.coordinator_id ? String(ld.coordinator_id) : "",
                     number_inpatient: String((ld.number_inpatient ?? 0) + 1) } : {}),
        }));
      }
    } catch (e) {
      setErr(errorText(e));
    }
  }

  async function runSearch() {
    if (!search.trim()) return;
    try {
      setResults(await api<Check[]>(`/api/patients/search?q=${encodeURIComponent(search.trim())}`));
    } catch (e) {
      setErr(errorText(e));
    }
  }

  const problems: string[] = [];
  if (f.full_name.trim().length < 2) problems.push("patient name");
  if (!f.gender) problems.push("sex");
  if (!f.age) problems.push("age band");
  if (!f.department_id) problems.push("department");
  if (!f.attending_clinician_id) problems.push("attending doctor");
  if (!ICD9.test(f.diag_1.trim())) problems.push("primary diagnosis (ICD-9 code)");
  for (const k of ["diag_2", "diag_3"] as const) if (f[k].trim() && !ICD9.test(f[k].trim())) problems.push(`valid code in ${k === "diag_2" ? "secondary" : "third"} diagnosis`);
  if (check?.currently_admitted) problems.push("discharge of the current stay first");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (problems.length) return;
    setBusy(true);
    setErr(null);
    const num = (k: keyof Form) => Number(f[k]);
    try {
      const r = await post<EncounterSummary & { readmission: boolean }>("/api/encounters", {
        mrn: f.mrn.trim() || null, full_name: f.full_name, gender: f.gender, age: f.age,
        phone_e164: f.phone_e164.trim() || null, preferred_language: f.preferred_language,
        department_id: num("department_id"), ward: f.ward.trim() || null, bed_number: f.bed_number.trim() || null,
        attending_clinician_id: num("attending_clinician_id"),
        assigned_coordinator_id: f.assigned_coordinator_id ? num("assigned_coordinator_id") : null,
        admission_type_id: num("admission_type_id"), admission_source_id: num("admission_source_id"),
        time_in_hospital: num("time_in_hospital"), num_lab_procedures: num("num_lab_procedures"), num_procedures: num("num_procedures"),
        num_medications: num("num_medications"), number_diagnoses: num("number_diagnoses"),
        number_outpatient: num("number_outpatient"), number_emergency: num("number_emergency"), number_inpatient: num("number_inpatient"),
        diag_1: f.diag_1.trim(), diag_2: f.diag_2.trim() || null, diag_3: f.diag_3.trim() || null,
        A1Cresult: f.A1Cresult, max_glu_serum: f.max_glu_serum, change: f.change, diabetesMed: f.diabetesMed, insulin: f.insulin,
        is_synthetic: f.is_synthetic,
      });
      toast("ok", r.readmission
        ? `30-day readmission ${r.encounter_code} admitted and flagged high priority for ${r.attending}`
        : `${r.encounter_code} admitted and assigned to ${r.attending}. Next: upload reports.`);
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
      <PageHeader title="Admit patient" subtitle="Find a returning patient or register a new one, open the stay and route it to a doctor. The doctor runs the readmission-risk evaluation later." />
      <form onSubmit={submit} noValidate>
        <Section title="1. Find or register the patient" tour="fd-find">
          <div className="row" style={{ alignItems: "end" }}>
            <Field label="Search existing patients"><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or MRN"
                                                          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); runSearch(); } }} /></Field>
            <button type="button" className="btn" onClick={runSearch}>Search</button>
            <span className="muted">or leave the MRN empty to register a new patient ({suggested || "next number"}).</span>
          </div>
          {results.length > 0 && (
            <ul className="checklist">
              {results.map((r) => r.patient && (
                <li key={r.patient.id}>
                  <span className="grow"><strong>{r.patient.full_name}</strong> · {r.patient.mrn}
                    <span className="cell-sub">{r.currently_admitted ? `Admitted now (${r.open_encounter_code})` : r.last_discharge ? `Last discharged ${date(r.last_discharge.discharged_at)} (${r.last_discharge.days_ago} days ago)` : "No previous stays"}</span></span>
                  {r.within_30_days && <span className="badge band-high">Within 30 days</span>}
                  <button type="button" className="btn small" onClick={() => { setResults([]); setSearch(""); lookup(r.patient!.mrn); }}>Use</button>
                </li>
              ))}
            </ul>
          )}
          {check?.currently_admitted && <p className="notice alert">This patient is already admitted ({check.open_encounter_code}). Discharge that stay before opening a new one.</p>}
          {check?.within_30_days && check.last_discharge && (
            <div className="notice alert" role="alert" data-tour="fd-readmit-alert">
              <strong>30-day readmission.</strong> Discharged {check.last_discharge.days_ago} days ago from {check.last_discharge.encounter_code} ({check.last_discharge.department}).
              Admitting now will close that stay as <strong>readmitted within 30 days</strong>, count one more prior inpatient stay, and flag this patient <strong>high priority</strong> for the doctor.
            </div>
          )}
          {existing && !check?.within_30_days && !check?.currently_admitted && <p className="notice">Returning patient: details filled in from their record.</p>}
          <div className="grid-2" style={{ marginTop: 12 }}>
            <Field label="MRN (patient ID)" hint={existing ? "Existing patient" : `Leave empty to use ${suggested || "the next number"}`}>
              <input value={f.mrn} onChange={(e) => set("mrn", e.target.value.toUpperCase())} onBlur={(e) => lookup(e.target.value)} placeholder={suggested} />
            </Field>
            <Field label="Full name"><input value={f.full_name} disabled={existing} onChange={(e) => set("full_name", e.target.value)} autoComplete="off" /></Field>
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
            <Field label="Preferred language for discharge notes">
              <select value={f.preferred_language} onChange={(e) => set("preferred_language", e.target.value)}>
                {LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </Field>
          </div>
          {!existing && <label className="check"><input type="checkbox" checked={f.is_synthetic} onChange={(e) => set("is_synthetic", e.target.checked)} /> Test / synthetic patient (keep ticked: this prototype must not hold real patient data)</label>}
        </Section>

        <div className="grid-2">
          <Section title="2. Stay and routing" tour="fd-routing">
            <Field label="Department">
              <select value={f.department_id} onChange={(e) => setF((x) => ({ ...x, department_id: e.target.value, attending_clinician_id: "", assigned_coordinator_id: "" }))}>
                <option value="">Choose…</option>{active.map((d) => <option key={d.id} value={d.id}>{d.name}{d.bed_count != null ? ` (${Math.max(0, d.bed_count - d.occupied_beds)} beds free)` : ""}</option>)}
              </select>
            </Field>
            <div className="grid-2" style={{ gap: 12 }}>
              <Field label="Ward"><input value={f.ward} onChange={(e) => set("ward", e.target.value)} placeholder="e.g. Ward 3" /></Field>
              <Field label="Bed number"><input value={f.bed_number} onChange={(e) => set("bed_number", e.target.value)} placeholder="e.g. 12" /></Field>
            </div>
            <Field label="Attending doctor (required)" hint={f.department_id && !doctors.length ? "No doctors in this department yet: ask Admin to create one." : "The patient appears in this doctor's queue."}>
              <select value={f.attending_clinician_id} disabled={!f.department_id} onChange={(e) => set("attending_clinician_id", e.target.value)}>
                <option value="">Choose…</option>{doctors.map((d) => <option key={d.id} value={d.id}>{d.full_name} · {d.department}</option>)}
              </select>
            </Field>
            <Field label="Care coordinator (default for follow-up)">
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
            <Field label="Primary diagnosis (ICD-9 code)" error={f.diag_1 && !ICD9.test(f.diag_1.trim()) ? "Use an ICD-9 code such as 428 or 250.02" : null}>
              <input value={f.diag_1} onChange={(e) => set("diag_1", e.target.value)} placeholder="e.g. 428" />
            </Field>
            <div className="chip-row" style={{ marginBottom: 12 }}>
              {COMMON_DX.map(([code, label]) => (
                <button type="button" key={code} className="chip" aria-pressed={f.diag_1 === code} onClick={() => set("diag_1", code)}>{code} {label}</button>
              ))}
            </div>
            <div className="grid-2" style={{ gap: 12 }}>
              <Field label="Secondary diagnosis (optional)"><input value={f.diag_2} onChange={(e) => set("diag_2", e.target.value)} placeholder="e.g. 250.02" /></Field>
              <Field label="Third diagnosis (optional)"><input value={f.diag_3} onChange={(e) => set("diag_3", e.target.value)} placeholder="e.g. 401" /></Field>
              {NUMBERS.map(([k, label, min, max]) => (
                <Field key={k} label={label}><input type="number" min={min} max={max} value={f[k] as string} onChange={(e) => set(k, e.target.value)} /></Field>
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
            <p className="muted">Lab PDFs and clinical notes are uploaded on the patient's page after admission.</p>
          </Section>
        </div>
        <div className="card row" style={{ position: "sticky", bottom: 0, marginTop: 8 }}>
          {problems.length ? <span className="muted">Still needed: {problems.join(", ")}</span> : <span className="success-text">{check?.within_30_days ? "Ready to admit as a 30-day readmission" : "Ready to admit"}</span>}
          <span className="spacer" />
          {err && <span className="error-text" role="alert">{err}</span>}
          <Link className="btn" to="/front-desk">Cancel</Link>
          <button className="btn primary" type="submit" disabled={busy || problems.length > 0}>{busy ? "Admitting…" : check?.within_30_days ? "Admit as readmission" : "Admit patient"}</button>
        </div>
      </form>
    </>
  );
}
