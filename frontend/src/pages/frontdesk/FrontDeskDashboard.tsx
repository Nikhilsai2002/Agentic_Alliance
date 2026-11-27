import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Bar, BarChart as ReBarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip as ReTooltip, XAxis, YAxis } from "recharts";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  MessageSquare,
  PhoneCall,
  ShieldCheck,
  UserPlus,
  Users,
} from "lucide-react";
import { errorText, post, useApi } from "../../api";
import { useAuth } from "../../auth";
import { DashboardToolbar } from "../../components/DashboardToolbar";
import {
  Button,
  Card,
  ChartCard,
  DataTable,
  DashboardSkeleton,
  EmptyState,
  ErrorState,
  KpiCard,
  Modal,
  StatusChip,
  SyntheticBadge,
  useToast,
  type Column,
  type DateRangeValue,
} from "../../components/ds";
import { Field, PageHeader, Section } from "../../components/ui";
import { dateTime, num } from "../../format";
import { useDashboardData } from "../../hooks/useDashboardData";
import type { Department, EncounterSummary } from "../../types";

interface FrontDeskDash {
  kpis: {
    admissions_today: number;
    currently_admitted: number;
    unassigned: number;
    without_coordinator: number;
    readmissions_30d: number;
    reports_today: number;
    without_reports: number;
  };
  unassigned: EncounterSummary[];
  readmissions: EncounterSummary[];
  recent: EncounterSummary[];
  without_reports: EncounterSummary[];
  beds: { department: string; beds: number | null; occupied: number }[];
}

interface FrontDeskSummary {
  generated_at: string;
  kpis: {
    registrations_today: number;
    admissions_in_range: number;
    currently_admitted: number;
    unassigned: number;
    without_coordinator: number;
    readmissions_30d: number;
    upcoming_appointments: number;
    missed_appointments: number;
    consent_granted: number;
    consent_pending: number;
    consent_revoked: number;
    messages_scheduled: number;
    messages_sent: number;
    messages_failed: number;
    messages_replied: number;
  };
  appointments_upcoming: {
    id: number;
    encounter_id: number;
    encounter_code: string;
    patient_id: number;
    patient_name: string;
    mrn: string;
    department: string;
    starts_at: string;
    location: string;
    status: string;
    is_synthetic: boolean;
  }[];
  missed_appointments: FrontDeskSummary["appointments_upcoming"];
  messaging_queue: {
    counts: { scheduled: number; sent: number; failed: number; replied: number };
    items: {
      id: number;
      encounter_id: number;
      patient_name: string;
      channel: string;
      template_key: string;
      language: string;
      status: string;
      send_at: string;
    }[];
  };
  todays_calls: {
    id: number;
    encounter_id: number;
    encounter_code: string;
    patient_id: number;
    patient_name: string;
    mrn: string;
    department: string;
    phone_masked: string;
    has_phone: boolean;
    language: string;
    task_title: string;
    due_at: string | null;
    priority: "URGENT" | "TODAY";
    overdue: boolean;
    is_synthetic: boolean;
  }[];
  consent_patients: {
    patient_id: number;
    encounter_id: number;
    patient_name: string;
    mrn: string;
    department: string;
    language: string;
    phone_masked: string | null;
  }[];
}

export function IntakeTable({ rows, empty }: { rows: EncounterSummary[]; empty: string }) {
  const nav = useNavigate();
  if (!rows.length) return <EmptyState title={empty} />;
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr><th>Patient</th><th>Department</th><th>Ward / bed</th><th>Doctor</th><th>Coordinator</th><th>Admitted</th></tr>
        </thead>
        <tbody>
          {rows.map((e) => (
            <tr
              key={e.id}
              className="clickable"
              tabIndex={0}
              onClick={() => nav(`/patients/${e.id}`)}
              onKeyDown={(k) => k.key === "Enter" && nav(`/patients/${e.id}`)}
            >
              <td>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="cell-strong">{e.patient.full_name}</span>
                  {e.is_synthetic && <SyntheticBadge />}
                </div>
                <span className="cell-sub">{e.patient.mrn} · {e.encounter_code}</span>
                {e.is_readmission && <span className="badge band-high mt-1">30-day readmission</span>}
              </td>
              <td>{e.department.name}</td>
              <td>{[e.ward, e.bed_number && `Bed ${e.bed_number}`].filter(Boolean).join(" · ") || "—"}</td>
              <td>{e.attending ?? <span className="overdue-flag">Unassigned</span>}</td>
              <td>{e.coordinator ?? <span className="muted">—</span>}</td>
              <td className="text-xs">{dateTime(e.admitted_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function FrontDeskDashboard() {
  const { user } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const [range, setRange] = useState<DateRangeValue>({ preset: "30d", startDate: "", endDate: "" });
  const [departmentId, setDepartmentId] = useState("");

  const depts = useApi<Department[]>("/api/departments");
  const dash = useApi<FrontDeskDash>("/api/dashboard/front-desk");
  const summary = useDashboardData<FrontDeskSummary>("/api/analytics/front-desk-summary", range, departmentId);

  // Quick action modals
  const [bookOpen, setBookOpen] = useState(false);
  const [consentOpen, setConsentOpen] = useState(false);
  const [waOpen, setWaOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const [apptEnc, setApptEnc] = useState("");
  const [apptAt, setApptAt] = useState("");
  const [apptLoc, setApptLoc] = useState("Outpatient Clinic");

  const [consentPid, setConsentPid] = useState("");
  const [consentChannel, setConsentChannel] = useState("whatsapp");
  const [consentMethod, setConsentMethod] = useState("verbal_witnessed");
  const [consentRevoke, setConsentRevoke] = useState(false);

  const [waEnc, setWaEnc] = useState("");
  const [waTemplate, setWaTemplate] = useState("appointment_reminder");
  const [waResult, setWaResult] = useState<{ url: string; text: string; to: string } | null>(null);

  if (summary.loading && !summary.data) return <DashboardSkeleton />;
  if (summary.error && !summary.data) return <ErrorState message={summary.error} onRetry={summary.reload} />;

  const s = summary.data!;
  const k = s.kpis;
  const legacy = dash.data;

  async function bookAppointment() {
    setBusy(true);
    try {
      await post("/api/front-desk/appointments", {
        encounter_id: Number(apptEnc),
        starts_at: new Date(apptAt).toISOString(),
        location: apptLoc,
      });
      toast("ok", "Follow-up appointment booked");
      setBookOpen(false);
      summary.reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveConsent() {
    setBusy(true);
    try {
      await post("/api/front-desk/consents", {
        patient_id: Number(consentPid),
        channel: consentChannel,
        method: consentMethod,
        revoke: consentRevoke,
      });
      toast("ok", consentRevoke ? "Messaging consent revoked" : "Messaging consent recorded");
      setConsentOpen(false);
      summary.reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function generateWaLink() {
    setBusy(true);
    try {
      const r = await post<{ url: string; text: string; to: string }>("/api/front-desk/wa-link", {
        encounter_id: Number(waEnc),
        template: waTemplate,
      });
      setWaResult(r);
      toast("ok", "WhatsApp link generated and logged");
      summary.reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const msgChartData = [
    { name: "Scheduled", value: s.messaging_queue.counts.scheduled, fill: "#4F46E5" },
    { name: "Sent", value: s.messaging_queue.counts.sent, fill: "#0FB5AE" },
    { name: "Replied", value: s.messaging_queue.counts.replied, fill: "#12B76A" },
    { name: "Failed", value: s.messaging_queue.counts.failed, fill: "#D92D20" },
  ];

  const callColumns: Column<FrontDeskSummary["todays_calls"][number]>[] = [
    {
      key: "priority",
      header: "Priority",
      sortValue: (c) => c.priority,
      exportValue: (c) => c.priority,
      render: (c) => (
        <StatusChip status={c.priority === "URGENT" ? "OVERDUE" : "PENDING"} label={c.priority === "URGENT" ? "Urgent" : "Due today"} />
      ),
    },
    {
      key: "patient",
      header: "Patient",
      sortValue: (c) => c.patient_name,
      exportValue: (c) => `${c.patient_name} (${c.mrn})`,
      render: (c) => (
        <div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-semibold text-ink">{c.patient_name}</span>
            {c.is_synthetic && <SyntheticBadge />}
          </div>
          <div className="text-xs text-ink-2">{c.mrn} · {c.department}</div>
        </div>
      ),
    },
    {
      key: "task",
      header: "Call purpose",
      sortValue: (c) => c.task_title,
      exportValue: (c) => c.task_title,
      render: (c) => <span className="text-xs font-medium text-ink">{c.task_title}</span>,
    },
    {
      key: "phone",
      header: "Contact",
      sortValue: (c) => c.phone_masked,
      exportValue: (c) => c.phone_masked,
      render: (c) => (
        <span className="text-xs text-ink-2">
          {c.phone_masked} · {c.language.toUpperCase()}
        </span>
      ),
    },
    {
      key: "due",
      header: "Due",
      sortValue: (c) => c.due_at ?? "",
      exportValue: (c) => c.due_at ?? "",
      render: (c) => <span className={`text-xs ${c.overdue ? "overdue-flag" : "text-ink-2"}`}>{dateTime(c.due_at)}</span>,
    },
  ];

  const queueColumns: Column<FrontDeskSummary["messaging_queue"]["items"][number]>[] = [
    {
      key: "patient",
      header: "Patient",
      sortValue: (m) => m.patient_name,
      exportValue: (m) => m.patient_name,
      render: (m) => <span className="font-semibold text-xs text-ink">{m.patient_name}</span>,
    },
    {
      key: "channel",
      header: "Channel",
      sortValue: (m) => m.channel,
      exportValue: (m) => `${m.channel} (${m.language})`,
      render: (m) => <span className="text-xs uppercase">{m.channel} · {m.language}</span>,
    },
    {
      key: "status",
      header: "Status",
      sortValue: (m) => m.status,
      exportValue: (m) => m.status,
      render: (m) => <StatusChip status={m.status} />,
    },
    {
      key: "send_at",
      header: "Scheduled",
      sortValue: (m) => m.send_at,
      exportValue: (m) => m.send_at,
      render: (m) => <span className="text-xs">{dateTime(m.send_at)}</span>,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Front desk & intake coordination"
        subtitle="Patient registrations, appointments, consent status, messaging queue, and daily outreach calls. No clinical approvals or risk scoring."
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            {user?.role === "front_desk" && (
              <Link className="btn primary small" to="/admissions/new">
                <UserPlus className="w-3.5 h-3.5" /> Register / admit patient
              </Link>
            )}
            <Button size="sm" variant="secondary" icon={<CalendarClock className="w-3.5 h-3.5" />} onClick={() => setBookOpen(true)}>
              Book appointment
            </Button>
            <Button size="sm" variant="secondary" icon={<ShieldCheck className="w-3.5 h-3.5" />} onClick={() => setConsentOpen(true)}>
              Record consent
            </Button>
            <Button size="sm" variant="secondary" icon={<MessageSquare className="w-3.5 h-3.5" />} onClick={() => { setWaResult(null); setWaOpen(true); }}>
              Send wa.me link
            </Button>
          </div>
        }
      />

      <DashboardToolbar
        range={range}
        onRangeChange={setRange}
        departmentId={departmentId}
        onDepartmentChange={setDepartmentId}
        departments={depts.data}
        lastUpdated={summary.lastUpdated}
        onRefresh={() => {
          summary.reload();
          dash.reload();
        }}
      />

      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3" data-tour="kpis">
        <KpiCard hero label="Registrations today" value={num(k.registrations_today)} numericValue={k.registrations_today} hint={`${k.admissions_in_range} admissions in range`} icon={<Users className="w-4 h-4" />} to="/patients?status=ADMITTED" />
        <KpiCard label="Waiting for doctor" value={num(k.unassigned)} numericValue={k.unassigned} tone={k.unassigned ? "alert" : "ok"} hint={`${k.without_coordinator} without coordinator`} to="/patients?unassigned=true" />
        <KpiCard label="Upcoming appointments" value={num(k.upcoming_appointments)} numericValue={k.upcoming_appointments} icon={<CalendarClock className="w-4 h-4" />} />
        <KpiCard label="Missed appointments" value={num(k.missed_appointments)} numericValue={k.missed_appointments} tone={k.missed_appointments ? "alert" : "ok"} hint="Rescue outreach" icon={<AlertTriangle className="w-4 h-4" />} />
        <KpiCard label="Consent pending / revoked" value={`${k.consent_pending} / ${k.consent_revoked}`} hint={`${k.consent_granted} granted`} tone={k.consent_revoked ? "warn" : undefined} icon={<CheckCircle2 className="w-4 h-4" />} />
        <KpiCard label="Messages queued / failed" value={`${k.messages_scheduled} / ${k.messages_failed}`} hint={`${k.messages_replied} replied`} tone={k.messages_failed ? "alert" : "ok"} icon={<MessageSquare className="w-4 h-4" />} />
      </div>

      {/* Today's calls Daily Plan */}
      <Card className="space-y-3" tour="fd-calls">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <PhoneCall className="w-4 h-4 text-role" aria-hidden="true" />
            <div>
              <h2 className="text-base font-bold m-0">Today's calls — Daily Plan</h2>
              <p className="text-xs text-ink-2 m-0">Prioritised outreach queue (clinical details omitted).</p>
            </div>
          </div>
          <span className="text-xs font-semibold text-role tabular-nums">{s.todays_calls.length} calls</span>
        </div>
        <DataTable
          rows={s.todays_calls}
          columns={callColumns}
          rowKey={(c) => c.id}
          searchable
          searchPlaceholder="Filter calls by patient or MRN…"
          csvFilename="careguard_todays_calls.csv"
          pageSize={6}
          emptyTitle="No urgent calls due today"
          onRowClick={(c) => nav(`/patients/${c.encounter_id}`)}
        />
      </Card>

      {/* Upcoming appointments & Missed-appointment rescue list */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold m-0">Upcoming appointments timeline</h2>
            <span className="text-xs font-semibold text-ink-2">{s.appointments_upcoming.length} booked</span>
          </div>
          {!s.appointments_upcoming.length ? (
            <EmptyState title="No upcoming appointments" description="Use Book appointment above to schedule a follow-up visit." />
          ) : (
            <ul className="timeline">
              {s.appointments_upcoming.slice(0, 8).map((a) => (
                <li key={a.id}>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <Link className="font-semibold text-sm text-ink no-underline hover:underline" to={`/patients/${a.encounter_id}`}>
                        {a.patient_name}
                      </Link>
                      <span className="text-xs text-ink-2 ml-1.5">{a.mrn}</span>
                    </div>
                    <StatusChip status="BOOKED" label={dateTime(a.starts_at)} />
                  </div>
                  <div className="text-xs text-ink-2 mt-0.5">{a.location} · {a.department}</div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold m-0">No-shows & missed-appointment rescue</h2>
            <StatusChip status={s.missed_appointments.length ? "MISSED" : "COMPLETED"} label={`${s.missed_appointments.length} missed`} />
          </div>
          {!s.missed_appointments.length ? (
            <EmptyState title="No missed appointments" description="All scheduled follow-ups are on track." />
          ) : (
            <ul className="checklist">
              {s.missed_appointments.slice(0, 8).map((a) => (
                <li key={a.id}>
                  <StatusChip status="MISSED" label="Missed" />
                  <span className="grow">
                    <Link className="font-semibold text-sm text-ink" to={`/patients/${a.encounter_id}`}>{a.patient_name}</Link>
                    <span className="cell-sub">{a.mrn} · {a.location} · {dateTime(a.starts_at)}</span>
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setApptEnc(String(a.encounter_id));
                      setApptLoc(a.location);
                      setBookOpen(true);
                    }}
                  >
                    Rebook
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {/* Messaging queue chart + table */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard
          title="Messaging queue status"
          subtitle="Scheduled, sent, replied, and failed messages in the selected range"
          chart={
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ReBarChart data={msgChartData} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 12, fill: "var(--ink-2)" }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--ink-2)" }} />
                  <ReTooltip
                    contentStyle={{
                      background: "var(--surface)",
                      borderColor: "var(--line)",
                      borderRadius: "12px",
                      fontSize: "12px",
                    }}
                  />
                  <Bar dataKey="value" name="Messages" radius={[8, 8, 0, 0]}>
                    {msgChartData.map((entry) => (
                      <Cell key={entry.name} fill={entry.fill} />
                    ))}
                  </Bar>
                </ReBarChart>
              </ResponsiveContainer>
            </div>
          }
          table={
            <table className="data">
              <thead><tr><th>Stage</th><th className="num">Messages</th></tr></thead>
              <tbody>
                {msgChartData.map((m) => (
                  <tr key={m.name}><td>{m.name}</td><td className="num">{m.value}</td></tr>
                ))}
              </tbody>
            </table>
          }
        />

        <Card className="space-y-3">
          <h2 className="text-base font-bold m-0">Recent messaging queue</h2>
          <DataTable
            rows={s.messaging_queue.items}
            columns={queueColumns}
            rowKey={(m) => m.id}
            csvFilename="careguard_messaging_queue.csv"
            pageSize={5}
            emptyTitle="No queued messages in this window"
          />
        </Card>
      </div>

      {/* Unassigned / 30-day readmissions / Beds */}
      {legacy && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Section title="30-day readmissions & unassigned intake" tour="fd-readmissions">
            <IntakeTable rows={legacy.unassigned.length ? legacy.unassigned : legacy.readmissions} empty="No unassigned patients or 30-day readmissions." />
          </Section>
          <Section title="Beds by department">
            {legacy.beds.length ? (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Department</th><th className="num">Occupied</th><th className="num">Beds</th><th className="num">Free</th></tr></thead>
                  <tbody>
                    {legacy.beds.map((b) => (
                      <tr key={b.department}>
                        <td>{b.department}</td>
                        <td className="num">{b.occupied}</td>
                        <td className="num">{b.beds ?? "—"}</td>
                        <td className={`num ${b.beds != null && b.beds - b.occupied <= 0 ? "overdue-flag" : ""}`}>
                          {b.beds != null ? b.beds - b.occupied : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState title="No departments yet" />
            )}
          </Section>
        </div>
      )}

      {/* Book appointment modal */}
      <Modal
        title="Book follow-up appointment"
        open={bookOpen}
        onClose={() => setBookOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setBookOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={!apptEnc || !apptAt || !apptLoc.trim()} onClick={bookAppointment}>
              Book appointment
            </Button>
          </>
        }
      >
        <Field label="Patient / stay">
          <select value={apptEnc} onChange={(e) => setApptEnc(e.target.value)}>
            <option value="">Choose patient…</option>
            {s.consent_patients.map((p) => (
              <option key={p.encounter_id} value={p.encounter_id}>
                {p.patient_name} ({p.mrn}) · {p.department}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Appointment date & time">
          <input type="datetime-local" value={apptAt} onChange={(e) => setApptAt(e.target.value)} />
        </Field>
        <Field label="Clinic / location">
          <input value={apptLoc} onChange={(e) => setApptLoc(e.target.value)} />
        </Field>
      </Modal>

      {/* Record consent modal */}
      <Modal
        title="Record messaging consent"
        open={consentOpen}
        onClose={() => setConsentOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConsentOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={!consentPid} onClick={saveConsent}>
              {consentRevoke ? "Revoke consent" : "Save consent"}
            </Button>
          </>
        }
      >
        <Field label="Patient">
          <select value={consentPid} onChange={(e) => setConsentPid(e.target.value)}>
            <option value="">Choose patient…</option>
            {s.consent_patients.map((p) => (
              <option key={p.patient_id} value={p.patient_id}>
                {p.patient_name} ({p.mrn})
              </option>
            ))}
          </select>
        </Field>
        <div className="grid-2">
          <Field label="Channel">
            <select value={consentChannel} onChange={(e) => setConsentChannel(e.target.value)}>
              <option value="whatsapp">WhatsApp</option>
              <option value="sms">SMS</option>
            </select>
          </Field>
          <Field label="Method">
            <select value={consentMethod} onChange={(e) => setConsentMethod(e.target.value)}>
              <option value="verbal_witnessed">Verbal (witnessed)</option>
              <option value="signed_form">Signed form</option>
              <option value="patient_initiated">Patient initiated</option>
            </select>
          </Field>
        </div>
        <label className="check">
          <input type="checkbox" checked={consentRevoke} onChange={(e) => setConsentRevoke(e.target.checked)} />
          <span>Revoke existing messaging consent</span>
        </label>
      </Modal>

      {/* Send wa.me link modal */}
      <Modal
        title="Generate WhatsApp (wa.me) outreach link"
        open={waOpen}
        onClose={() => setWaOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setWaOpen(false)}>Close</Button>
            <Button variant="primary" loading={busy} disabled={!waEnc} onClick={generateWaLink}>
              Generate link
            </Button>
          </>
        }
      >
        <p className="text-xs text-ink-2">
          Approved templates contain no diagnosis or medication names. Generating a link records an outbound event in the audit log.
        </p>
        <Field label="Patient / stay">
          <select value={waEnc} onChange={(e) => setWaEnc(e.target.value)}>
            <option value="">Choose patient…</option>
            {s.consent_patients.filter((p) => p.phone_masked).map((p) => (
              <option key={p.encounter_id} value={p.encounter_id}>
                {p.patient_name} ({p.mrn}) · {p.phone_masked}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Message template">
          <select value={waTemplate} onChange={(e) => setWaTemplate(e.target.value)}>
            <option value="appointment_reminder">Follow-up appointment reminder</option>
            <option value="checkin_invite">Post-visit check-in invite (BETTER / SAME / WORSE)</option>
            <option value="general_care">General care coordination contact</option>
          </select>
        </Field>
        {waResult && (
          <div className="rounded-xl bg-role-soft border border-[color:var(--role-accent-tint)] p-3 space-y-2 text-xs">
            <div className="font-semibold text-ink">Preview (to {waResult.to}):</div>
            <p className="m-0 text-ink">{waResult.text}</p>
            <a
              href={waResult.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 font-bold text-role hover:underline"
            >
              Open wa.me link <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        )}
      </Modal>
    </div>
  );
}
