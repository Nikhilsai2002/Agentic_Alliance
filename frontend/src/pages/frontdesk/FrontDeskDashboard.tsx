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
import { api, errorText, post, useApi } from "../../api";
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
    encounter_id: number | null;
    encounter_code: string | null;
    patient_id: number | null;
    patient_name: string;
    mrn: string | null;
    department: string;
    starts_at: string;
    location: string;
    status: string;
    is_synthetic: boolean;
    source?: "phone_booking" | "follow_up";
    phone_masked?: string;
    reason?: string | null;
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
    appointment_id?: number;
    encounter_id: number | null;
    encounter_code: string | null;
    patient_id: number | null;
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

  // Check-up booking for a new caller (not yet a patient)
  const [caller, setCaller] = useState({ name: "", phone: "", dept: "", at: "", reason: "General check-up" });
  const [rebook, setRebook] = useState<{ id: number; name: string; at: string } | null>(null);
  const frontDesk = user?.role === "front_desk";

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
      await post("/api/front-desk/bookings", {
        caller_name: caller.name,
        phone: caller.phone,
        department_id: Number(caller.dept),
        starts_at: new Date(caller.at).toISOString(),
        reason: caller.reason,
      });
      toast("ok", `Check-up booked for ${caller.name}`);
      setBookOpen(false);
      setCaller({ name: "", phone: "", dept: "", at: "", reason: "General check-up" });
      summary.reload();
    } catch (e) {
      toast("error", errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function updateBooking(id: number, action: "arrived" | "no_show" | "cancel" | "reschedule", at?: string) {
    setBusy(true);
    try {
      await api(`/api/front-desk/bookings/${id}`, {
        method: "PATCH",
        body: JSON.stringify(action === "reschedule" ? { action, starts_at: new Date(at!).toISOString() } : { action }),
      });
      toast("ok", { arrived: "Marked as arrived", no_show: "Marked as no-show", cancel: "Booking cancelled", reschedule: "Check-up rebooked" }[action]);
      setRebook(null);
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
    { name: "Scheduled", value: s.messaging_queue.counts.scheduled, fill: "#334859" },
    { name: "Sent", value: s.messaging_queue.counts.sent, fill: "#0B9B6C" },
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
            {frontDesk && (
              <Button size="sm" variant="secondary" icon={<CalendarClock className="w-3.5 h-3.5" />} onClick={() => setBookOpen(true)}>
                Book appointment
              </Button>
            )}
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
              <p className="text-xs text-ink-2 m-0">
                {frontDesk
                  ? "Reminder calls for check-ups you booked today, and rescue calls for missed ones. Admitted patients are called by their care coordinator."
                  : "Prioritised outreach queue (clinical details omitted)."}
              </p>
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
          emptyTitle={frontDesk ? "No check-up calls due today" : "No urgent calls due today"}
          onRowClick={(c) => { if (c.encounter_id) nav(`/patients/${c.encounter_id}`); }}
        />
      </Card>

      {/* Upcoming appointments & Missed-appointment rescue list */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold m-0">Upcoming appointments timeline</h2>
            <span className="text-xs font-semibold text-ink-2">{s.appointments_upcoming.length} booked</span>
          </div>
          {frontDesk && <p className="text-xs text-ink-2 m-0">Check-ups you booked for new callers.</p>}
          {!s.appointments_upcoming.length ? (
            <EmptyState title="No upcoming appointments" description={frontDesk ? "Use Book appointment above when a new caller asks for a check-up." : "No follow-up visits booked."} />
          ) : (
            <ul className="timeline">
              {s.appointments_upcoming.slice(0, 8).map((a) => (
                <li key={a.id}>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      {a.encounter_id ? (
                        <Link className="font-semibold text-sm text-ink no-underline hover:underline" to={`/patients/${a.encounter_id}`}>
                          {a.patient_name}
                        </Link>
                      ) : <span className="font-semibold text-sm text-ink">{a.patient_name}</span>}
                      <span className="text-xs text-ink-2 ml-1.5">{a.mrn ?? `New caller · ${a.phone_masked}`}</span>
                    </div>
                    <StatusChip status="BOOKED" label={dateTime(a.starts_at)} />
                  </div>
                  <div className="text-xs text-ink-2 mt-0.5">{[a.reason, a.location, a.department].filter(Boolean).join(" · ")}</div>
                  {a.source === "phone_booking" && frontDesk && (
                    <div className="flex gap-1.5 mt-1.5 flex-wrap">
                      <Button size="sm" variant="secondary" disabled={busy} onClick={() => updateBooking(a.id, "arrived")}>Arrived</Button>
                      <Button size="sm" variant="secondary" disabled={busy} onClick={() => setRebook({ id: a.id, name: a.patient_name, at: "" })}>Reschedule</Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => updateBooking(a.id, "cancel")}>Cancel</Button>
                    </div>
                  )}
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
          {frontDesk && <p className="text-xs text-ink-2 m-0">Callers who missed a check-up you booked. Call them and rebook.</p>}
          {!s.missed_appointments.length ? (
            <EmptyState title="No missed appointments" description="All scheduled follow-ups are on track." />
          ) : (
            <ul className="checklist">
              {s.missed_appointments.slice(0, 8).map((a) => (
                <li key={a.id}>
                  <StatusChip status="MISSED" label="Missed" />
                  <span className="grow">
                    {a.encounter_id
                      ? <Link className="font-semibold text-sm text-ink" to={`/patients/${a.encounter_id}`}>{a.patient_name}</Link>
                      : <span className="font-semibold text-sm text-ink">{a.patient_name}</span>}
                    <span className="cell-sub">{a.mrn ?? a.phone_masked} · {a.location} · {dateTime(a.starts_at)}</span>
                  </span>
                  {a.source === "phone_booking" && frontDesk && (
                    <Button size="sm" variant="secondary" onClick={() => setRebook({ id: a.id, name: a.patient_name, at: "" })}>
                      Rebook
                    </Button>
                  )}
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

      {/* Beds (30-day readmissions & unassigned intake moved to each care coordinator's dashboard) */}
      {legacy && (
        <div className="grid grid-cols-1 gap-4">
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

      {/* Book a check-up for a new caller */}
      <Modal
        title="Book a check-up for a new caller"
        open={bookOpen}
        onClose={() => setBookOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setBookOpen(false)}>Cancel</Button>
            <Button variant="primary" loading={busy}
                    disabled={caller.name.trim().length < 2 || caller.phone.replace(/\D/g, "").length < 10 || !caller.dept || !caller.at}
                    onClick={bookAppointment}>
              Book check-up
            </Button>
          </>
        }
      >
        <p className="text-xs text-ink-2 m-0">
          For people who phone the desk and are not yet patients. Existing patients' follow-up visits are booked by their care coordinator.
        </p>
        <div className="grid-2">
          <Field label="Caller's full name">
            <input value={caller.name} onChange={(e) => setCaller({ ...caller, name: e.target.value })} autoComplete="off" />
          </Field>
          <Field label="Mobile number" hint="Used to match existing patients and for the reminder call">
            <input type="tel" value={caller.phone} onChange={(e) => setCaller({ ...caller, phone: e.target.value })} placeholder="10-digit mobile" />
          </Field>
          <Field label="Department">
            <select value={caller.dept} onChange={(e) => setCaller({ ...caller, dept: e.target.value })}>
              <option value="">Choose…</option>
              {(depts.data ?? []).filter((d) => d.is_active).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Field>
          <Field label="Date & time">
            <input type="datetime-local" value={caller.at} onChange={(e) => setCaller({ ...caller, at: e.target.value })} />
          </Field>
        </div>
        <Field label="Visit type" hint="No symptoms or diagnoses here; the doctor records those at the visit">
          <select value={caller.reason} onChange={(e) => setCaller({ ...caller, reason: e.target.value })}>
            <option>General check-up</option>
            <option>Diabetes check-up</option>
            <option>Heart check-up</option>
            <option>Specialist consultation</option>
          </select>
        </Field>
      </Modal>

      {/* Reschedule a caller's check-up */}
      <Modal
        title={rebook ? `Reschedule check-up for ${rebook.name}` : "Reschedule"}
        open={!!rebook}
        onClose={() => setRebook(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRebook(null)}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={!rebook?.at} onClick={() => rebook && updateBooking(rebook.id, "reschedule", rebook.at)}>
              Save new time
            </Button>
          </>
        }
      >
        <Field label="New date & time">
          <input type="datetime-local" value={rebook?.at ?? ""} onChange={(e) => rebook && setRebook({ ...rebook, at: e.target.value })} />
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
