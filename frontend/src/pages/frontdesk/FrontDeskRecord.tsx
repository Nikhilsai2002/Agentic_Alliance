import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorText, put } from "../../api";
import { ReportsPanel } from "../../components/reports";
import { Field, PageHeader, Section, StatusChip, Synthetic, useToast } from "../../components/ui";
import { date, dateTime } from "../../format";
import type { FrontDeskRecord, StaffOption } from "../../types";

const LANGS: [string, string][] = [["en", "English"], ["hi", "Hindi"], ["ta", "Tamil"], ["te", "Telugu"], ["mr", "Marathi"], ["bn", "Bengali"], ["kn", "Kannada"], ["ml", "Malayalam"], ["gu", "Gujarati"], ["es", "Spanish"]];
const DOCTOR_STATUS: Record<string, string> = {
  AWAITING_EVALUATION: "Waiting for doctor's evaluation", READY_FOR_REVIEW: "Doctor reviewing discharge",
  HELD: "Discharge on hold", AWAITING_COORDINATOR: "Discharge approved: coordinator completing checklist",
  APPROVED: "Discharged", PLAN_DECIDED: "Plan decided",
};

/** Front Desk view: registration, contact, stay, routing and reports. No risk or plan. */
export function FrontDeskRecordView({ d, reload }: { d: FrontDeskRecord; reload: () => void }) {
  const toast = useToast();
  const [stay, setStay] = useState({ ward: d.ward ?? "", bed_number: d.bed_number ?? "", discharge_disposition: d.discharge_disposition ?? "",
                                     phone_e164: d.demographics.phone ?? "", preferred_language: d.demographics.preferred_language });
  const [route, setRoute] = useState({ doctor: d.attending_id ? String(d.attending_id) : "", coordinator: d.coordinator_id ? String(d.coordinator_id) : "" });
  const [doctors, setDoctors] = useState<StaffOption[]>([]);
  const [coords, setCoords] = useState<StaffOption[]>([]);
  const [beds, setBeds] = useState<{ automatic: boolean; free_count: number; free: { ward: string; bed: string }[] } | null>(null);

  useEffect(() => {
    const q = `department_id=${d.department.id}`;
    api<StaffOption[]>(`/api/staff?role=clinician&${q}`).then(setDoctors).catch(() => {});
    api<StaffOption[]>(`/api/staff?role=coordinator&${q}`).then(setCoords).catch(() => {});
    // vacant beds, counting this patient's own bed as available to keep
    api<typeof beds>(`/api/departments/${d.department.id}/beds?exclude_encounter_id=${d.id}`).then(setBeds).catch(() => {});
  }, [d.department.id, d.id]);

  async function saveStay() {
    try {
      await api(`/api/encounters/${d.id}/stay`, { method: "PATCH", body: JSON.stringify({ ...stay, phone_e164: stay.phone_e164 || "" }) });
      toast("ok", "Stay and contact details saved");
      reload();
    } catch (e) {
      toast("error", errorText(e));
    }
  }
  async function saveRoute() {
    try {
      await put(`/api/encounters/${d.id}/assignment`, { attending_clinician_id: Number(route.doctor), assigned_coordinator_id: route.coordinator ? Number(route.coordinator) : null });
      toast("ok", "Assignment updated; the doctor has been notified");
      reload();
    } catch (e) {
      toast("error", errorText(e));
    }
  }
  const admitted = d.status === "ADMITTED";
  return (
    <>
      <PageHeader title={d.patient.full_name}
                  subtitle={<>{d.patient.mrn} · {d.encounter_code} · {d.department.name}{d.ward ? ` · ${d.ward}` : ""}{d.bed_number ? ` · Bed ${d.bed_number}` : ""} · {d.patient.sex}, {d.patient.age_band}{d.demographics.aadhaar ? ` · Aadhaar ${d.demographics.aadhaar}` : ""} {d.is_synthetic && <Synthetic />}</>}
                  actions={<div className="row">
                    {d.is_readmission && <span className="badge band-high">30-day readmission</span>}
                    <StatusChip status={d.status} />
                    <StatusChip status={d.doctor_status === "HELD" ? "OVERDUE" : d.doctor_status === "APPROVED" ? "COMPLETED" : "PENDING"} label={DOCTOR_STATUS[d.doctor_status]} />
                  </div>} />
      <div className="grid-2">
        <Section title="Clinical reports" tour="fd-reports">
          <ReportsPanel patientId={d.patient.id} encounterId={d.id} reports={d.reports} canUpload onChange={reload} />
        </Section>
        <Section title="Routing">
          <Field label="Attending doctor">
            <select value={route.doctor} onChange={(e) => setRoute({ ...route, doctor: e.target.value })} disabled={!admitted}>
              <option value="">Choose…</option>{doctors.map((x) => <option key={x.id} value={x.id}>{x.full_name} · {x.department}</option>)}
            </select>
          </Field>
          <Field label="Care coordinator">
            <select value={route.coordinator} onChange={(e) => setRoute({ ...route, coordinator: e.target.value })} disabled={!admitted}>
              <option value="">Not assigned</option>{coords.map((x) => <option key={x.id} value={x.id}>{x.full_name} · {x.department}</option>)}
            </select>
          </Field>
          {admitted ? <button className="btn primary" disabled={!route.doctor} onClick={saveRoute}>Save assignment</button>
            : <p className="muted">Discharged {dateTime(d.discharged_at)}.</p>}
        </Section>
        <Section title="Stay and contact">
          <div className="grid-2" style={{ gap: 12 }}>
            {beds?.automatic && admitted ? (
              <Field label="Ward and bed (vacant beds only)" hint={`${beds.free_count} beds free besides this one`}>
                <select value={stay.bed_number} onChange={(e) => {
                  const b = beds.free.find((x) => x.bed === e.target.value);
                  setStay({ ...stay, bed_number: e.target.value, ward: b?.ward ?? stay.ward });
                }}>
                  {beds.free.map((b) => <option key={b.bed} value={b.bed}>{b.ward} · Bed {b.bed}{b.bed === d.bed_number ? " (current)" : ""}</option>)}
                </select>
              </Field>
            ) : (
              <>
                <Field label="Ward"><input value={stay.ward} disabled={!admitted} onChange={(e) => setStay({ ...stay, ward: e.target.value })} /></Field>
                <Field label="Bed number"><input value={stay.bed_number} disabled={!admitted} onChange={(e) => setStay({ ...stay, bed_number: e.target.value })} /></Field>
              </>
            )}
            <Field label="Phone"><input type="tel" value={stay.phone_e164} onChange={(e) => setStay({ ...stay, phone_e164: e.target.value })} /></Field>
            <Field label="Preferred language">
              <select value={stay.preferred_language} onChange={(e) => setStay({ ...stay, preferred_language: e.target.value })}>
                {LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </Field>
          </div>
          <Field label="Discharge disposition" hint="Where the patient goes after discharge">
            <select value={stay.discharge_disposition} onChange={(e) => setStay({ ...stay, discharge_disposition: e.target.value })}>
              <option value="">Not yet known</option><option>Home</option><option>Home with home health service</option>
              <option>Skilled nursing facility</option><option>Transfer to another hospital</option><option>Left against medical advice</option>
            </select>
          </Field>
          <button className="btn" onClick={saveStay}>Save</button>
        </Section>
        <Section title="Admissions history">
          <table className="data">
            <thead><tr><th>Stay</th><th>Department</th><th>Admitted</th><th>Discharged</th></tr></thead>
            <tbody>{d.encounters.map((e) => (
              <tr key={e.id}><td>{e.current ? <strong>{e.encounter_code}</strong> : <Link to={`/patients/${e.id}`}>{e.encounter_code}</Link>}
                {e.is_readmission && <span className="cell-sub overdue-flag">30-day readmission</span>}</td>
                <td>{e.department}</td><td>{date(e.admitted_at)}</td><td>{date(e.discharged_at)}</td></tr>
            ))}</tbody>
          </table>
        </Section>
      </div>
    </>
  );
}
