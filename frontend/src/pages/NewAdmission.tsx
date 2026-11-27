import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, errorText, post, useApi } from "../api";
import { useAuth } from "../auth";
import { Empty, Field, Loading, PageHeader, Section, useToast } from "../components/ui";
import type { Department, EncounterSummary } from "../types";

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

interface Form {
  mrn: string; full_name: string; gender: string; age: string; phone_e164: string; preferred_language: string;
  department_id: string; admission_type_id: string; admission_source_id: string; time_in_hospital: string;
  num_lab_procedures: string; num_procedures: string; num_medications: string; number_diagnoses: string;
  number_outpatient: string; number_emergency: string; number_inpatient: string;
  diag_1: string; diag_2: string; diag_3: string; A1Cresult: string; max_glu_serum: string;
  change: string; diabetesMed: string; insulin: string; is_synthetic: boolean;
}
const EMPTY: Form = {
  mrn: "", full_name: "", gender: "", age: "", phone_e164: "", preferred_language: "en",
  department_id: "", admission_type_id: "1", admission_source_id: "7", time_in_hospital: "4",
  num_lab_procedures: "40", num_procedures: "1", num_medications: "15", number_diagnoses: "7",
  number_outpatient: "0", number_emergency: "0", number_inpatient: "0",
  diag_1: "", diag_2: "", diag_3: "", A1Cresult: "", max_glu_serum: "",
  change: "No", diabetesMed: "Yes", insulin: "No", is_synthetic: true,
};
const NUMBERS: [keyof Form, string, number, number, string?][] = [
  ["time_in_hospital", "Length of stay (days)", 1, 30],
  ["num_lab_procedures", "Lab tests this stay", 0, 200],
  ["num_procedures", "Procedures this stay", 0, 10],
  ["num_medications", "Medications this stay", 0, 100],
  ["number_diagnoses", "Number of diagnoses", 1, 20],
  ["number_inpatient", "Inpatient stays, past year", 0, 30],
  ["number_emergency", "Emergency visits, past year", 0, 50],
  ["number_outpatient", "Outpatient visits, past year", 0, 50],
];
const ICD9 = /^(V\d{2}(\.\d{1,2})?|E\d{3}(\.\d)?|\d{3}(\.\d{1,2})?)$/i;

/** Admit a patient from the UI. The encounter is scored by the model immediately. */
export function NewAdmissionPage() {
  const { user } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const depts = useApi<Department[]>("/api/departments");
  const [f, setF] = useState<Form>(EMPTY);
  const [suggested, setSuggested] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof Form, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));

  const active = (depts.data ?? []).filter((d) => d.is_active);
  const myDept = user?.department_id ?? null;

  useEffect(() => {
    api<{ mrn: string }>("/api/admissions/next-mrn").then((r) => setSuggested(r.mrn)).catch(() => {});
  }, []);
  useEffect(() => {
    if (myDept) set("department_id", String(myDept));
    else if (active.length === 1) set("department_id", String(active[0].id));
  }, [myDept, active.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const problems: string[] = [];
  if (f.full_name.trim().length < 2) problems.push("patient name");
  if (!f.gender) problems.push("sex");
  if (!f.age) problems.push("age band");
  if (!f.department_id) problems.push("department");
  if (!ICD9.test(f.diag_1.trim())) problems.push("primary diagnosis (ICD-9 code)");
  for (const k of ["diag_2", "diag_3"] as const) if (f[k].trim() && !ICD9.test(f[k].trim())) problems.push(`valid code in ${k === "diag_2" ? "secondary" : "third"} diagnosis`);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (problems.length) return;
    setBusy(true);
    setErr(null);
    const num = (k: keyof Form) => Number(f[k]);
    try {
      const r = await post<EncounterSummary & { readmission: boolean; scored: boolean }>("/api/encounters", {
        mrn: f.mrn.trim() || null, full_name: f.full_name, gender: f.gender, age: f.age,
        phone_e164: f.phone_e164.trim() || null, preferred_language: f.preferred_language,
        department_id: num("department_id"), admission_type_id: num("admission_type_id"), admission_source_id: num("admission_source_id"),
        time_in_hospital: num("time_in_hospital"), num_lab_procedures: num("num_lab_procedures"), num_procedures: num("num_procedures"),
        num_medications: num("num_medications"), number_diagnoses: num("number_diagnoses"),
        number_outpatient: num("number_outpatient"), number_emergency: num("number_emergency"), number_inpatient: num("number_inpatient"),
        diag_1: f.diag_1.trim(), diag_2: f.diag_2.trim() || null, diag_3: f.diag_3.trim() || null,
        A1Cresult: f.A1Cresult, max_glu_serum: f.max_glu_serum, change: f.change, diabetesMed: f.diabetesMed, insulin: f.insulin,
        is_synthetic: f.is_synthetic,
      });
      const risk = r.risk ? `${r.risk.band.toLowerCase()} risk, ${(r.risk.probability * 100).toFixed(1)}%` : "score unavailable";
      toast("ok", `${r.readmission ? "Readmission" : "Admission"} ${r.encounter_code} created (${risk})`);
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
        <PageHeader title="New admission" />
        <Empty title="No departments yet">
          {user?.role === "admin" ? <>Add a department first: <Link to="/admin/departments">Departments</Link>.</> : "Ask an administrator to add departments first."}
        </Empty>
      </>
    );
  }

  return (
    <>
      <PageHeader title="New admission" subtitle="Admit a patient. When you save, the model scores their 30-day readmission risk straight away; you can then generate and review a care plan." />
      <form onSubmit={submit} noValidate>
        <div className="grid-2">
          <Section title="Patient">
            <Field label="MRN (patient ID)" hint={`Leave empty to use ${suggested || "the next number"}. Enter an existing MRN to record a readmission.`}>
              <input value={f.mrn} onChange={(e) => set("mrn", e.target.value.toUpperCase())} placeholder={suggested} />
            </Field>
            <Field label="Full name"><input value={f.full_name} onChange={(e) => set("full_name", e.target.value)} autoComplete="off" /></Field>
            <div className="grid-2" style={{ gap: 12 }}>
              <Field label="Sex">
                <select value={f.gender} onChange={(e) => set("gender", e.target.value)}>
                  <option value="">Choose…</option><option>Female</option><option>Male</option>
                </select>
              </Field>
              <Field label="Age band">
                <select value={f.age} onChange={(e) => set("age", e.target.value)}>
                  <option value="">Choose…</option>{AGE_BANDS.map((a) => <option key={a} value={a}>{a.replace("[", "").replace(")", "")} years</option>)}
                </select>
              </Field>
              <Field label="Phone (optional)"><input type="tel" value={f.phone_e164} onChange={(e) => set("phone_e164", e.target.value)} placeholder="+91…" /></Field>
              <Field label="Preferred language">
                <select value={f.preferred_language} onChange={(e) => set("preferred_language", e.target.value)}>
                  <option value="en">English</option><option value="hi">Hindi</option>
                </select>
              </Field>
            </div>
            <label className="check"><input type="checkbox" checked={f.is_synthetic} onChange={(e) => set("is_synthetic", e.target.checked)} /> Test / synthetic patient (keep ticked: this prototype must not hold real patient data)</label>
          </Section>

          <Section title="Admission">
            <Field label="Department">
              <select value={f.department_id} disabled={!!myDept} onChange={(e) => set("department_id", e.target.value)}>
                <option value="">Choose…</option>{active.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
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
            </div>
          </Section>

          <Section title="This stay and history">
            <div className="grid-2" style={{ gap: 12 }}>
              {NUMBERS.map(([k, label, min, max]) => (
                <Field key={k} label={label}>
                  <input type="number" min={min} max={max} value={f[k] as string} onChange={(e) => set(k, e.target.value)} />
                </Field>
              ))}
            </div>
          </Section>

          <Section title="Tests and medicines">
            <div className="grid-2" style={{ gap: 12 }}>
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
              <Field label="Diabetes medicine changed this stay?">
                <select value={f.change} onChange={(e) => set("change", e.target.value)}>
                  <option value="No">No</option><option value="Ch">Yes, changed</option>
                </select>
              </Field>
              <Field label="On diabetes medicine?">
                <select value={f.diabetesMed} onChange={(e) => set("diabetesMed", e.target.value)}>
                  <option value="Yes">Yes</option><option value="No">No</option>
                </select>
              </Field>
              <Field label="Insulin dose">
                <select value={f.insulin} onChange={(e) => set("insulin", e.target.value)}>
                  <option value="No">Not on insulin</option><option value="Steady">Steady</option><option value="Up">Increased</option><option value="Down">Decreased</option>
                </select>
              </Field>
            </div>
          </Section>
        </div>
        <div className="card row" style={{ position: "sticky", bottom: 0, marginTop: 8 }}>
          {problems.length ? <span className="muted">Still needed: {problems.join(", ")}</span> : <span className="success-text">Ready to admit and score</span>}
          <span className="spacer" />
          {err && <span className="error-text" role="alert">{err}</span>}
          <button type="button" className="btn" onClick={() => nav(-1)}>Cancel</button>
          <button className="btn primary" type="submit" disabled={busy || problems.length > 0}>{busy ? "Admitting and scoring…" : "Admit patient"}</button>
        </div>
      </form>
    </>
  );
}
