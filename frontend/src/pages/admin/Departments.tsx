import { useState } from "react";
import { errorText, post, put, useApi } from "../../api";
import { Dialog, Empty, ErrorBox, Field, Loading, PageHeader, Section, StatusChip, useToast } from "../../components/ui";
import type { Department } from "../../types";

interface Form { id?: number; name: string; description: string; is_active: boolean }
const EMPTY: Form = { name: "", description: "", is_active: true };

export function DepartmentsPage() {
  const { data, error, loading, reload } = useApi<Department[]>("/api/departments");
  const [form, setForm] = useState<Form | null>(null);
  const [viewing, setViewing] = useState<Department | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  async function save() {
    if (!form) return;
    setBusy(true);
    setErr(null);
    try {
      const body = { name: form.name, description: form.description || null, is_active: form.is_active };
      if (form.id) await put(`/api/departments/${form.id}`, body);
      else await post("/api/departments", body);
      toast("ok", form.id ? "Department updated" : "Department added");
      setForm(null);
      reload();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Departments" subtitle="Add, edit and deactivate departments. Inactive departments cannot receive imported patients."
                  actions={<button className="btn primary" data-tour="add-department" onClick={() => { setErr(null); setForm(EMPTY); }}>+ Add department</button>} />
      {loading && !data ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} /> : !data?.length ? <Empty title="No departments yet" /> : (
        <Section title={`${data.length} departments`}>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Department</th><th className="num">Patients</th><th className="num">Staff</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {data.map((d) => (
                  <tr key={d.id}>
                    <td><span className="cell-strong">{d.name}</span><span className="cell-sub">{d.description ?? "—"}</span></td>
                    <td className="num">{d.patients}</td>
                    <td className="num">{d.staff}</td>
                    <td><StatusChip status={d.is_active ? "COMPLETED" : "CANCELLED"} label={d.is_active ? "Active" : "Inactive"} /></td>
                    <td><div className="row">
                      <button className="btn small" onClick={() => setViewing(d)}>View</button>
                      <button className="btn small" onClick={() => { setErr(null); setForm({ id: d.id, name: d.name, description: d.description ?? "", is_active: d.is_active }); }}>Edit</button>
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}

      <Dialog title={form?.id ? "Edit department" : "Add department"} open={!!form} onClose={() => setForm(null)}
              footer={<><button className="btn" onClick={() => setForm(null)}>Cancel</button>
                <button className="btn primary" disabled={busy || !form?.name.trim()} onClick={save}>{busy ? "Saving…" : "Save"}</button></>}>
        {form && (
          <>
            <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={80} required /></Field>
            <Field label="Description"><textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={300} /></Field>
            <label className="check"><input type="checkbox" checked={form.is_active} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} /> Active</label>
            {err && <p className="error-text" role="alert">{err}</p>}
          </>
        )}
      </Dialog>

      <Dialog title={viewing?.name ?? ""} open={!!viewing} onClose={() => setViewing(null)}>
        {viewing && (
          <dl className="kv">
            <dt>Description</dt><dd>{viewing.description ?? "—"}</dd>
            <dt>Status</dt><dd>{viewing.is_active ? "Active" : "Inactive"}</dd>
            <dt>Patients</dt><dd>{viewing.patients}</dd>
            <dt>Staff assigned</dt><dd>{viewing.staff}</dd>
          </dl>
        )}
      </Dialog>
    </>
  );
}
