const TZ = "Asia/Kolkata";

export const pct = (v: number | null | undefined, digits = 1) =>
  v == null ? "—" : `${(v * 100).toFixed(digits)}%`;

export const num = (v: number | null | undefined, digits = 0) =>
  v == null ? "—" : v.toLocaleString("en-IN", { maximumFractionDigits: digits, minimumFractionDigits: digits });

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: TZ, day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
  });
}

export function date(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-IN", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" });
}

/** For <input type="datetime-local"> in the user's time zone. */
export function toLocalInput(d: Date): string {
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 16);
}

/** Patient preferred languages (codes stored on the patient; same list as the server). */
export const LANGUAGE_NAME: Record<string, string> = {
  en: "English", hi: "Hindi", ta: "Tamil", te: "Telugu", mr: "Marathi", bn: "Bengali",
  kn: "Kannada", ml: "Malayalam", gu: "Gujarati", es: "Spanish",
};
export const languageName = (code: string | null | undefined) => (code ? LANGUAGE_NAME[code] ?? code : "English");

export const titleCase = (s: string) =>
  s.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export const REASONS: Record<string, string> = {
  already_arranged: "Already arranged",
  patient_declined: "Patient declined",
  clinical_judgement: "Clinical judgement",
  data_wrong: "Data is wrong",
  other: "Other",
};

export const ASSESSMENTS: Record<string, string> = {
  advise_home_care: "Advise home care",
  change_medicine: "Change medicine",
  bring_forward_appointment: "Bring forward the appointment (OPD visit)",
  readmit: "Readmit the patient",
  recommend_emergency_department: "Go to the emergency department now",
  other: "Other (comment required)",
};

export const READINESS: Record<string, string> = {
  NOT_ASSESSED: "Pending assessment",
  FIT_FOR_DISCHARGE: "Fit for discharge",
  DISCHARGE_POSTPONED: "Discharge postponed",
  NOT_FIT_FOR_DISCHARGE: "Not fit for discharge",
};

export const OUTCOMES: Record<string, string> = {
  UNKNOWN: "Unknown (not yet verified)",
  READMITTED_30D: "Readmitted within 30 days",
  NOT_READMITTED_30D: "Not readmitted within 30 days",
};
