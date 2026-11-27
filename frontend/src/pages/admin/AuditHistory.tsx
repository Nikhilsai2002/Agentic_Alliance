import { useState } from "react";
import { api, errorText, useApi } from "../../api";
import { ErrorBox, Loading, PageHeader, Section, useToast } from "../../components/ui";
import { dateTime } from "../../format";
import type { StaffUser } from "../../types";

interface Row { id: number; at: string; user: string; role: string; action: string; activity: string; entity: string; entity_id: string | null; details: Record<string, unknown> | null; hash: string }
interface Page { page: number; page_size: number; total: number; items: Row[]; actions: string[] }

function summarise(r: Row): string {
  const d = r.details ?? {};
  const bits: string[] = [];
  if (d.encounter_id) bits.push(`encounter #${d.encounter_id}`);
  if (d.before && d.after && typeof d.after === "string") bits.push(`${d.before} → ${d.after}`);
  if (d.reason) bits.push(`reason: ${d.reason}`);
  if (d.concern) bits.push(`"${d.concern}"`);
  if (d.band) bits.push(`band ${d.band}`);
  if (d.accepted != null) bits.push(`${d.accepted} accepted, ${d.rejected} rejected`);
  return bits.join(" · ");
}

export function AuditHistoryPage() {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState("");
  const [userId, setUserId] = useState("");
  const qs = new URLSearchParams({ page: String(page), page_size: "50", ...(action && { action }), ...(userId && { user_id: userId }) });
  const { data, error, loading, reload } = useApi<Page>(`/api/audit-history?${qs}`);
  const users = useApi<StaffUser[]>("/api/users");
  const [verify, setVerify] = useState<string | null>(null);
  const toast = useToast();

  async function runVerify() {
    try {
      const v = await api<{ valid: boolean; checked: number; broken_at_id: number | null; limitation: string }>("/api/audit-logs/verify");
      setVerify(v.valid ? `Chain intact: ${v.checked} entries verified. ${v.limitation}` : `Chain broken at entry #${v.broken_at_id}. ${v.limitation}`);
    } catch (e) {
      toast("error", errorText(e));
    }
  }

  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;
  return (
    <>
      <PageHeader title="Audit history" subtitle="Who did what, and when. Every entry is hash-chained to the one before it, so later edits or deletions are detectable."
                  actions={<button className="btn" data-tour="verify-chain" onClick={runVerify}>Verify chain</button>} />
      {verify && <p className={`notice ${verify.startsWith("Chain broken") ? "alert" : ""}`} role="status">{verify}</p>}
      <Section title={data ? `${data.total.toLocaleString()} entries` : "Entries"}>
        <div className="filters">
          <label className="field"><span>Activity</span>
            <select value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }}>
              <option value="">All activities</option>
              {data?.actions.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </label>
          <label className="field"><span>User</span>
            <select value={userId} onChange={(e) => { setUserId(e.target.value); setPage(1); }}>
              <option value="">All users</option>
              {users.data?.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
            </select>
          </label>
        </div>
        {loading && !data ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
          <>
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Time</th><th>User</th><th>Activity</th><th>Details</th><th>Receipt</th></tr></thead>
                <tbody>
                  {data!.items.map((r) => (
                    <tr key={r.id}>
                      <td style={{ whiteSpace: "nowrap" }}>{dateTime(r.at)}</td>
                      <td>{r.user}<span className="cell-sub">{r.role}</span></td>
                      <td>{r.activity}<span className="cell-sub">{r.entity}{r.entity_id ? ` #${r.entity_id}` : ""}</span></td>
                      <td className="muted">{summarise(r) || "—"}</td>
                      <td className="mono" title="First 12 characters of this entry's SHA-256 hash">{r.hash}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <span className="muted">Page {page} of {pages}</span>
              <button className="btn small" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          </>
        )}
      </Section>
    </>
  );
}
