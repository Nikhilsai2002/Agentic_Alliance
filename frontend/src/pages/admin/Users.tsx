import { useMemo, useState } from "react";
import { errorText, post, put, useApi } from "../../api";
import { useAuth } from "../../auth";
import { Dialog, ErrorBox, Field, Loading, PageHeader, Section, StatusChip, useToast } from "../../components/ui";
import { dateTime } from "../../format";
import type { Health } from "../../api";
import type { Department, StaffUser } from "../../types";

const ROLES = [["admin", "Admin"], ["front_desk", "Front Desk"], ["clinician", "Doctor"], ["coordinator", "Care coordinator"], ["leader", "Leadership"]] as const;
const roleLabel = (r: string) => ROLES.find(([k]) => k === r)?.[1] ?? r;

interface Form { id?: number; email: string; first_name: string; last_name: string; role: StaffUser["role"]; department_id: string; is_active: boolean; username?: string; temporary_password: string }
interface Delivery { delivery: "email" | "manual"; email_status: "SENT" | "LOGGED" | "FAILED" | "MANUAL"; email_error: string | null; temporary_password: string | null; temporary_password_expires_at: string }
type Created = StaffUser & { credentials: Delivery };

/** Mirrors the server rule (first name + first letter of last name) for a live preview. */
function usernamePreview(first: string, last: string): string {
  const slug = (s: string) => s.normalize("NFKD").replace(/[^\x00-\x7F]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return (slug(first) + slug(last).slice(0, 1)).slice(0, 30);
}
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Same rules as the server for an admin-typed temporary password (empty = generate). */
function tempProblems(temp: string, username: string): string[] {
  if (!temp) return [];
  const out: string[] = [];
  if (temp.length < 10) out.push("at least 10 characters");
  if (!/[A-Za-z]/.test(temp) || !/\d/.test(temp)) out.push("a letter and a number");
  if (username && temp.toLowerCase().includes(username.toLowerCase())) out.push("must not contain the username");
  return out;
}

export function UsersPage() {
  const { user: me } = useAuth();
  const users = useApi<StaffUser[]>("/api/users");
  const depts = useApi<Department[]>("/api/departments");
  const health = useApi<Health>("/api/health");
  const manual = health.data?.email_delivery === "manual";
  const [resendTemp, setResendTemp] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [result, setResult] = useState<{ user: Created; resent: boolean } | null>(null);
  const [confirmResend, setConfirmResend] = useState<StaffUser | null>(null);
  const [roleFilter, setRoleFilter] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const rows = useMemo(() => (users.data ?? []).filter((u) => !roleFilter || u.role === roleFilter), [users.data, roleFilter]);
  const taken = useMemo(() => new Set((users.data ?? []).map((u) => u.username)), [users.data]);

  function openNew() {
    setErr(null);
    setForm({ email: "", first_name: "", last_name: "", role: "clinician", department_id: "", is_active: true, temporary_password: "" });
  }
  function openEdit(u: StaffUser) {
    setErr(null);
    setForm({ id: u.id, email: u.email, username: u.username, first_name: u.first_name ?? u.full_name, last_name: u.last_name ?? "", role: u.role, department_id: u.department_id?.toString() ?? "", is_active: u.is_active, temporary_password: "" });
  }

  async function save() {
    if (!form) return;
    setBusy(true);
    setErr(null);
    const dept = form.department_id ? Number(form.department_id) : null;
    try {
      if (form.id) {
        await put(`/api/users/${form.id}`, { first_name: form.first_name, last_name: form.last_name, role: form.role, department_id: dept, is_active: form.is_active });
        toast("ok", "User updated");
      } else {
        const created = await post<Created>("/api/users", { email: form.email.trim(), first_name: form.first_name, last_name: form.last_name, role: form.role, department_id: dept, temporary_password: manual && form.temporary_password ? form.temporary_password : null });
        setResult({ user: created, resent: false });
      }
      setForm(null);
      users.reload();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function resend(u: StaffUser) {
    setConfirmResend(null);
    try {
      const r = await post<Created>(`/api/users/${u.id}/resend-credentials`, { temporary_password: manual && resendTemp ? resendTemp : null });
      setResendTemp("");
      setResult({ user: r, resent: true });
      users.reload();
    } catch (e) {
      toast("error", errorText(e));
    }
  }

  async function toggleActive(u: StaffUser) {
    try {
      await put(`/api/users/${u.id}`, { first_name: u.first_name ?? u.full_name, last_name: u.last_name ?? "", role: u.role, department_id: u.department_id, is_active: !u.is_active });
      toast("ok", `${u.full_name} ${u.is_active ? "deactivated" : "activated"}`);
      users.reload();
    } catch (e) {
      toast("error", errorText(e));
    }
  }

  const self = form?.id === me?.id;
  const preview = form && !form.id ? usernamePreview(form.first_name, form.last_name) : "";
  const previewNote = preview && taken.has(preview) ? `${preview} is taken, so a number will be added (e.g. ${preview}2)` : undefined;
  const tempIssues = form && !form.id ? tempProblems(form.temporary_password, preview) : [];
  const canSave = !!form && !!form.first_name.trim() && (!!form.id || (!!form.last_name.trim() && EMAIL_RE.test(form.email.trim()) && !tempIssues.length));

  return (
    <>
      <PageHeader title="Users and roles"
                  subtitle={manual
                    ? "Five roles: Admin, Front Desk, Doctor, Care coordinator and Leadership. Enter a person's name, email, role and department. CareGuard creates their username; you give them a temporary password, and they choose their own at first sign-in."
                    : "Five roles: Admin, Front Desk, Doctor, Care coordinator and Leadership. Enter a person's name, email, role and department. CareGuard creates their username and emails them a temporary password; they choose their own password at first sign-in."}
                  actions={<button className="btn primary" data-tour="add-user" onClick={openNew}>+ Add user</button>} />
      {users.loading && !users.data ? <Loading /> : users.error ? <ErrorBox message={users.error} onRetry={users.reload} /> : (
        <Section title={`${rows.length} users`} tour="users-table" actions={
          <select aria-label="Filter by role" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
            <option value="">All roles</option>
            {ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>}>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>User</th><th>Username</th><th>Role</th><th>Department</th><th>Password</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {rows.map((u) => (
                  <tr key={u.id}>
                    <td><span className="cell-strong">{u.full_name}</span><span className="cell-sub">{u.email}</span></td>
                    <td className="mono">{u.username}</td>
                    <td>{roleLabel(u.role)}</td>
                    <td>{u.department}</td>
                    <td>{u.password_status === "set"
                      ? <StatusChip status="COMPLETED" label="Set by user" />
                      : u.temporary_password_expired
                        ? <StatusChip status="OVERDUE" label="Temporary: expired" />
                        : <StatusChip status="PENDING" label="Temporary: not yet changed" />}</td>
                    <td><StatusChip status={u.is_active ? "COMPLETED" : "CANCELLED"} label={u.is_active ? "Active" : "Inactive"} /></td>
                    <td><div className="row">
                      <button className="btn small" onClick={() => openEdit(u)}>Edit</button>
                      {u.id !== me?.id && <button className="btn small" onClick={() => { setResendTemp(""); setConfirmResend(u); }}>{manual ? "Reset temporary password" : "Resend sign-in details"}</button>}
                      {u.id !== me?.id && (
                        <button className={`btn small ${u.is_active ? "danger" : ""}`} onClick={() => toggleActive(u)}>
                          {u.is_active ? "Deactivate" : "Activate"}
                        </button>
                      )}
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}

      <Dialog title={form?.id ? "Edit user" : "Add user"} open={!!form} onClose={() => setForm(null)}
              footer={<><button className="btn" onClick={() => setForm(null)}>Cancel</button>
                <button className="btn primary" onClick={save} disabled={busy || !canSave}>
                  {busy ? (form?.id ? "Saving…" : manual ? "Creating…" : "Creating and emailing…") : form?.id ? "Save" : manual ? "Create user" : "Create user and email sign-in details"}</button></>}>
        {form && (
          <>
            <div className="grid-2" style={{ gap: 12 }}>
              <Field label="First name"><input value={form.first_name} autoComplete="off" onChange={(e) => setForm({ ...form, first_name: e.target.value })} /></Field>
              <Field label="Last name"><input value={form.last_name} autoComplete="off" onChange={(e) => setForm({ ...form, last_name: e.target.value })} /></Field>
            </div>
            <Field label="Email" hint={form.id ? "Email cannot be changed" : "Sign-in details are sent here"}
                   error={!form.id && form.email && !EMAIL_RE.test(form.email.trim()) ? "Enter a valid email address" : null}>
              <input type="email" value={form.email} disabled={!!form.id} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </Field>
            <div className="grid-2" style={{ gap: 12 }}>
              <Field label="Role">
                <select value={form.role} disabled={self} onChange={(e) => setForm({ ...form, role: e.target.value as Form["role"] })}>
                  {ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </Field>
              <Field label="Department" hint="'All departments' gives hospital-wide access">
                <select value={form.department_id} onChange={(e) => setForm({ ...form, department_id: e.target.value })}>
                  <option value="">All departments</option>
                  {(depts.data ?? []).filter((d) => d.is_active || d.id.toString() === form.department_id).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </Field>
            </div>
            {form.id ? (
              <p className="muted">Username: <span className="mono">{form.username}</span> (cannot be changed). To reset the password, use Resend sign-in details.</p>
            ) : (
              <>
                <p className="notice">Username will be <span className="mono"><strong>{preview || "…"}</strong></span>
                  {previewNote ? ` (${previewNote})` : ""}.{" "}
                  {manual ? "Email is off on this site, so you will give the user their sign-in details yourself."
                          : "A temporary password is generated and emailed with the username."}</p>
                {manual && (
                  <Field label="Temporary password (optional)" hint="Leave empty to generate a strong one. At least 10 characters with a letter and a number. The user must change it at first sign-in."
                         error={tempIssues.length ? `Needs ${tempIssues.join(", ")}` : null}>
                    <input type="text" autoComplete="off" spellCheck={false} className="mono" value={form.temporary_password}
                           onChange={(e) => setForm({ ...form, temporary_password: e.target.value })} placeholder="Generate automatically" />
                  </Field>
                )}
              </>
            )}
            {form.id && !self && (
              <label className="check"><input type="checkbox" checked={form.is_active} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} /> Active</label>
            )}
            {err && <p className="error-text" role="alert">{err}</p>}
          </>
        )}
      </Dialog>

      <Dialog title={manual ? `Reset temporary password for ${confirmResend?.full_name ?? ""}?` : `Resend sign-in details to ${confirmResend?.full_name ?? ""}?`}
              open={!!confirmResend} onClose={() => setConfirmResend(null)}
              footer={<><button className="btn" onClick={() => setConfirmResend(null)}>Cancel</button>
                <button className="btn primary" disabled={manual && tempProblems(resendTemp, confirmResend?.username ?? "").length > 0}
                        onClick={() => confirmResend && resend(confirmResend)}>{manual ? "Reset password" : "Send new temporary password"}</button></>}>
        {manual ? (
          <>
            <p>{confirmResend?.full_name}'s current password stops working. Give them the new temporary password yourself; they must choose their own at next sign-in.</p>
            <Field label="New temporary password (optional)" hint="Leave empty to generate one."
                   error={tempProblems(resendTemp, confirmResend?.username ?? "").length ? `Needs ${tempProblems(resendTemp, confirmResend?.username ?? "").join(", ")}` : null}>
              <input type="text" autoComplete="off" spellCheck={false} className="mono" value={resendTemp} onChange={(e) => setResendTemp(e.target.value)} placeholder="Generate automatically" />
            </Field>
          </>
        ) : (
          <p>A new temporary password will be emailed to <strong>{confirmResend?.email}</strong>. Their current password stops working, and they must choose a new one at next sign-in.</p>
        )}
      </Dialog>

      <Dialog title={result?.resent ? "Sign-in details reset" : "User created"} open={!!result} onClose={() => setResult(null)}
              footer={<button className="btn primary" onClick={() => setResult(null)}>Done</button>}>
        {result && <CredentialsResult r={result.user} />}
      </Dialog>
    </>
  );
}

function CredentialsResult({ r }: { r: Created }) {
  const c = r.credentials;
  const toast = useToast();
  return (
    <>
      <div className="cred-box">
        <div><strong>{r.full_name}</strong> · {roleLabel(r.role)} · {r.department}</div>
        <div>Username: <span className="mono"><strong>{r.username}</strong></span></div>
        <div className="muted">Temporary password expires {dateTime(c.temporary_password_expires_at)}</div>
      </div>
      {c.email_status === "SENT" && (
        <p className="success-text">✓ Username and temporary password emailed to {r.email}. You do not see the password; only the user does.</p>
      )}
      {c.delivery === "manual" && c.temporary_password && (
        <>
          <p className="notice">Give these sign-in details to {r.first_name ?? r.full_name} privately (in person or by phone). The temporary password is shown only now; they must change it at first sign-in.</p>
          <div className="cred-box">
            <div>Username: <span className="mono"><strong>{r.username}</strong></span></div>
            <div>Temporary password: <span className="mono"><strong>{c.temporary_password}</strong></span></div>
            <div className="muted">Sign in at {window.location.origin}</div>
          </div>
          <button className="btn small" onClick={() => navigator.clipboard?.writeText(
            `CareGuard AI sign-in\nUsername: ${r.username}\nTemporary password: ${c.temporary_password}\nSign in at ${window.location.origin}\nYou will be asked to choose your own password.`,
          ).then(() => toast("ok", "Sign-in details copied"))}>Copy sign-in details</button>
        </>
      )}
      {c.delivery !== "manual" && c.email_status !== "SENT" && c.temporary_password && (
        <>
          <p className="notice warn">
            {c.email_status === "FAILED" ? <>The email could not be sent{c.email_error ? ` (${c.email_error})` : ""}.</> : "Email is not configured on this server (console mode)."}{" "}
            Give the user this temporary password privately. It is shown only once.
          </p>
          <div className="cred-box row">
            <span>Temporary password: <span className="mono"><strong>{c.temporary_password}</strong></span></span>
            <button className="btn small" onClick={() => navigator.clipboard?.writeText(c.temporary_password!).then(() => toast("ok", "Copied"))}>Copy</button>
          </div>
        </>
      )}
    </>
  );
}
