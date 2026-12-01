import { useApi } from "../api";
import { date } from "../format";
import { Empty, ErrorBox, Loading, Section } from "./ui";
import type { AbhaProfile } from "./AbhaPanel";

interface Summary {
  window_months: number; inpatient: number; emergency: number; outpatient: number; records: number;
  facilities: number; conditions?: { code: string; name: string | null }[];
  latest_hba1c?: { value: number; unit: string; date: string } | null; medicines?: string[];
}
interface Consent { id: number; status: string; purpose: { text: string }; date_from: string; date_to: string; expires_at: string; decided_at: string | null; summary: Summary | null }
interface Rec {
  id: number; hi_type: string; encounter_class: string | null; facility: string | null; date: string; title: string;
  codes: { code: string; name: string | null }[]; data: Record<string, unknown> | null;
}
interface AbhaView { linked: boolean; mode: string; profile?: AbhaProfile; consents?: Consent[]; records?: Rec[]; records_visible?: boolean }

const KIND: Record<string, string> = { IMP: "Inpatient", EMER: "Emergency", AMB: "Outpatient" };
const STATUS: Record<string, string> = {
  REQUESTED: "Waiting for patient", GRANTED: "Granted", DENIED: "Declined by patient", REVOKED: "Revoked", EXPIRED: "Expired (records erased)",
};

function RecordsTable({ records }: { records: Rec[] }) {
  return (
    <div style={{ overflowX: "auto" }}><table className="data">
      <thead><tr><th>Date</th><th>Type</th><th>Record</th><th>Facility</th></tr></thead>
      <tbody>{records.map((r) => (
        <tr key={r.id}>
          <td>{date(r.date)}</td>
          <td>{r.encounter_class ? KIND[r.encounter_class] : r.hi_type === "DiagnosticReport" ? "Lab report" : "Prescription"}</td>
          <td>{r.title}{r.codes.length > 0 && <div className="cell-sub">{r.codes.map((c) => `${c.code} ${c.name ?? ""}`).join(" · ")}</div>}
            {r.data && "value" in r.data && <div className="cell-sub">{String(r.data.test)}: {String(r.data.value)}{String(r.data.unit ?? "")}</div>}
            {r.data && Array.isArray(r.data.medicines) && <div className="cell-sub">{(r.data.medicines as string[]).join(", ")}</div>}
          </td>
          <td>{r.facility ?? "—"}</td>
        </tr>
      ))}</tbody>
    </table></div>
  );
}

/** Records fetched from ABHA under the patient's consent. `compact`: the Front Desk's
 *  Clinical reports section (ABHA line + records only). */
export function AbhaRecords({ encounterId, compact = false }: { encounterId: number; compact?: boolean }) {
  const { data, error, loading, reload } = useApi<AbhaView>(`/api/abha/encounters/${encounterId}`);
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorBox message={error ?? "Could not load ABHA"} onRetry={reload} />;
  if (!data.linked || !data.profile) {
    return <Empty title="No ABHA linked">{compact ? "This patient has no ABHA linked, so there are no ABHA reports." : "The front desk can link or create the patient's ABHA at admission."}</Empty>;
  }
  const p = data.profile;
  const granted = data.consents?.find((c) => c.status === "GRANTED" || c.status === "EXPIRED");
  const s = granted?.summary;
  if (compact) {
    return (
      <div style={{ display: "grid", gap: 10 }}>
        <p style={{ margin: 0 }}>ABHA <span className="mono">{p.abha_number}</span>{p.abha_address && ` · ${p.abha_address}`}
          {granted && <span className="muted"> · consent {STATUS[granted.status]?.toLowerCase()}, valid until {date(granted.expires_at)}</span>}</p>
        {data.records?.length ? <RecordsTable records={data.records} />
          : <p className="muted" style={{ margin: 0 }}>{granted?.status === "EXPIRED" ? "The consent has expired, so the ABHA reports were erased."
              : granted ? "No reports are linked to this ABHA." : "No ABHA reports fetched (the patient's consent was not given)."}</p>}
      </div>
    );
  }
  return (
    <div style={{ display: "grid", gap: 16 }}>
    <div className="grid-2">
      <Section title="ABHA">
        <dl className="kv">
          <dt>ABHA number</dt><dd className="mono">{p.abha_number}</dd>
          <dt>ABHA address</dt><dd>{p.abha_address ?? "—"}</dd>
          <dt>Name</dt><dd>{p.full_name}{p.kyc_verified && " · KYC verified"}</dd>
          <dt>How linked</dt><dd>{p.source === "created" ? "Created at this hospital (Aadhaar OTP)" : "Existing ABHA, verified by OTP"}</dd>
        </dl>
        {data.mode === "simulator" && <p className="muted">ABHA simulator: synthetic records for the demo.</p>}
      </Section>
      <Section title="Consents">
        {data.consents?.length ? (
          <div style={{ overflowX: "auto" }}><table className="data">
            <thead><tr><th>Purpose</th><th>Period</th><th>Status</th><th>Valid until</th></tr></thead>
            <tbody>{data.consents.map((c) => (
              <tr key={c.id}><td>{c.purpose.text}</td><td>{date(c.date_from)} – {date(c.date_to)}</td><td>{STATUS[c.status] ?? c.status}</td><td>{date(c.expires_at)}</td></tr>
            ))}</tbody>
          </table></div>
        ) : <p className="muted">No consent requested yet.</p>}
        <p className="muted" style={{ marginTop: 8 }}>Records are erased when a consent expires or is revoked. The visit counts already used for the risk score stay in this admission.</p>
      </Section>
    </div>
      {s && (
        <Section title={`Summary, past ${s.window_months} months`}>
          <div className="abha-counts">
            <div><b>{s.inpatient}</b><span>inpatient stays</span></div>
            <div><b>{s.emergency}</b><span>emergency visits</span></div>
            <div><b>{s.outpatient}</b><span>outpatient visits</span></div>
          </div>
          {s.latest_hba1c && <p>Latest HbA1c: <strong>{s.latest_hba1c.value}{s.latest_hba1c.unit}</strong> ({date(s.latest_hba1c.date)})</p>}
          {!!s.conditions?.length && <p>Conditions: {s.conditions.map((c) => `${c.code} ${c.name ?? ""}`.trim()).join(" · ")}</p>}
          {!!s.medicines?.length && <p>Recent medicines: {s.medicines.join(", ")}</p>}
          <p className="muted">Inpatient, emergency and outpatient counts feed the model's past-year visit inputs. Conditions add to its number of diagnoses.</p>
        </Section>
      )}
      <Section title={`Records (${data.records?.length ?? 0})`}>
        {data.records?.length ? <RecordsTable records={data.records} /> : <p className="muted">{granted?.status === "EXPIRED" ? "The consent has expired, so the records were erased." : "No records held."}</p>}
      </Section>
    </div>
  );
}
