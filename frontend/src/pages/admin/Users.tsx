import { useMemo, useState } from "react";
import { errorText, post, put, useApi } from "../../api";
import { useAuth } from "../../auth";
import { Dialog, ErrorBox, Field, Loading, PageHeader, Section, StatusChip, useToast } from "../../components/ui";
import type { Department, StaffUser } from "../../types";

const ROLES = [["clinician", "Clinician"], ["coordinator", "Care coordinator"], ["leader", "Hospital leadership"], ["admin", "Administrator"]] as const;
const roleLabel = (r: string) => ROLES.find(([k]) => k === r)?.[1] ?? r;

interface Form { id?: number; email: string; full_name: string; role: StaffUser["role"]; department_id: string; is_senior: boolean; is_active: boolean; password: string }

export function UsersPage() {
  const { user: me } = useAuth();
  const users = useApi<StaffUser[]>("/api/users");
  const depts = useApi<Department[]>("/api/departments");
  const [form, setForm] = useState<Form | null>(null);
  const [roleFilter, setRoleFilter] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const rows = useMemo(() => (users.data ?? []).filter((u) => !roleFilter || u.role === roleFilter), [users.data, roleFilter]);

  function openNew() {
    setErr(null);
    setForm({ email: "", full_name: "", role: "clinician", department_id: "", is_senior: false, is_active: true, password: "" });
  }
  function openEdit(u: StaffUser) {
    setErr(null);
    setForm({ id: u.id, email: u.email, full_name: u.full_name, role: u.role, department_id: u.department_id?.toString() ?? "", is_senior: u.is_senior, is_active: u.is_active, password: "" });
  }

  async function save() {
    if (!form) return;
    setBusy(true);
    setErr(null);
    const dept = form.department_id ? Number(form.department_id) : null;
    try {
      if (form.id) {
        await put(`/api/users/${form.id}`, { full_name: form.full_name, role: form.role, department_id: dept, is_senior: form.is_senior, is_active: form.is_active, password: form.password || null });
      } else {
        await post("/api/users", { email: form.email, full_name: form.full_name, role: form.role, department_id: dept, is_senior: form.is_senior, password: form.password });
      }
      toast("ok", form.id ? "User updated" : "User added");
      setForm(null);
      users.reload();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(u: StaffUser) {
    try {
      await put(`/api/users/${u.id}`, { full_name: u.full_name, role: u.role, department_id: u.department_id, is_senior: u.is_senior, is_active: !u.is_active });
      toast("ok", `${u.full_name} ${u.is_active ? "deactivated" : "activated"}`);
      users.reload();
    } catch (e) {
      toast("error", errorText(e));
    }
  }

  const self = form?.id === me?.id;
  return (
    <>
      <PageHeader title="Users and roles" subtitle="Add staff, assign a role and department, and activate or deactivate accounts. Staff with a department see only that department's patients."
                  actions={<button className="btn primary" onClick={openNew}>+ Add user</button>} />
      {users.loading && !users.data ? <Loading /> : users.error ? <ErrorBox message={users.error} onRetry={users.reload} /> : (
        <Section title={`${rows.length} users`} actions={
          <select aria-label="Filter by role" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
            <option value="">All roles</option>
            {ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>}>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>User</th><th>Role</th><th>Department</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {rows.map((u) => (
                  <tr key={u.id}>
                    <td><span className="cell-strong">{u.full_name}</span><span className="cell-sub">{u.email}</span></td>
                    <td>{roleLabel(u.role)}{u.is_senior && <span className="cell-sub">Senior (escalation level 2)</span>}</td>
                    <td>{u.department}</td>
                    <td><StatusChip status={u.is_active ? "COMPLETED" : "CANCELLED"} label={u.is_active ? "Active" : "Inactive"} /></td>
                    <td className="row">
                      <button className="btn small" onClick={() => openEdit(u)}>Edit</button>
                      {u.id !== me?.id && (
                        <button className={`btn small ${u.is_active ? "danger" : ""}`} onClick={() => toggleActive(u)}>
                          {u.is_active ? "Deactivate" : "Activate"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}

      <Dialog title={form?.id ? "Edit user" : "Add user"} open={!!form} onClose={() => setForm(null)}
              footer={<><button className="btn" onClick={() => setForm(null)}>Cancel</button>
                <button className="btn primary" onClick={save}
                        disabled={busy || !form?.full_name.trim() || (!form?.id && (!form?.email || (form?.password.length ?? 0) < 10))}>
                  {busy ? "Saving…" : "Save"}</button></>}>
        {form && (
          <>
            <Field label="Email"><input type="email" value={form.email} disabled={!!form.id} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label="Full name"><input value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></Field>
            <div className="grid-2" style={{ gap: 12 }}>
              <Field label="Role">
                <select value={form.role} disabled={self} onChange={(e) => setForm({ ...form, role: e.target.value as Form["role"] })}>
                  {ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </Field>
              <Field label="Department" hint="Leave as 'All departments' for hospital-wide access">
                <select value={form.department_id} onChange={(e) => setForm({ ...form, department_id: e.target.value })}>
                  <option value="">All departments</option>
                  {(depts.data ?? []).filter((d) => d.is_active || d.id.toString() === form.department_id).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </Field>
            </div>
            {form.role === "clinician" && (
              <label className="check"><input type="checkbox" checked={form.is_senior} onChange={(e) => setForm({ ...form, is_senior: e.target.checked })} /> Senior clinician (receives escalations that pass their SLA)</label>
            )}
            {form.id && !self && (
              <label className="check"><input type="checkbox" checked={form.is_active} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} /> Active</label>
            )}
            <Field label={form.id ? "New password (optional)" : "Temporary password"} hint="At least 10 characters. Share it with the user privately.">
              <input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </Field>
            {err && <p className="error-text" role="alert">{err}</p>}
          </>
        )}
      </Dialog>
    </>
  );
}
