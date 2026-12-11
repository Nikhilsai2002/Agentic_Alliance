import { errorText, put } from "../api";
import { useAuth } from "../auth";
import { dateTime } from "../format";
import type { EncounterDetail, ReadinessItem } from "../types";
import { StatusChip, useToast } from "./ui";

const OWNER: Record<string, string> = { clinician: "Doctor", coordinator: "Care coordinator" };

/** What each discharge checklist item means, in plain words, shown under its label. */
export const ITEM_HELP: Record<string, string> = {
  med_reconciliation: "The doctor compares the medicines taken before admission with the discharge list, so nothing is missed, duplicated or wrongly stopped.",
  pending_results: "The doctor checks for any test results still awaited and decides who will follow them up after discharge.",
  follow_up_booked: "A check-up with the doctor or clinic is booked for within 7 days of going home, and the patient knows the date and time.",
  transport: "The patient has a confirmed way to get home (family, taxi or ambulance) and the pickup time is agreed.",
  caregiver: "A family member or friend who will help at home is named, and their phone number is recorded so the team can reach them.",
  teach_back: "Explain the medicines, diet and warning signs, then ask the patient or caregiver to repeat them in their own words to confirm they understood.",
  messaging_consent: "Ask whether the patient agrees to receive follow-up reminders on WhatsApp or SMS, and record their answer.",
  emergency_instructions: "Tell the patient which warning signs need urgent help and to call 112, in the language they are most comfortable with.",
};

/** Which items this user may tick right now (mirrors the server rules). */
export function canTickItem(role: string | undefined, item: ReadinessItem, d: EncounterDetail): boolean {
  if (d.status !== "ADMITTED" || role !== item.owner_role) return false;
  return item.owner_role === "clinician" ? !d.handover_pending : d.handover_pending;
}

/** Discharge checklist split by owner. Each person ticks only their own items:
 *  the doctor before approving, the coordinator after the doctor hands over. */
export function DischargeChecklist({ d, reload, only }: { d: EncounterDetail; reload: () => void; only?: "clinician" | "coordinator" }) {
  const { user } = useAuth();
  const toast = useToast();
  async function setItem(key: string, status: string) {
    try {
      await put(`/api/readiness/${d.id}/${key}`, { status });
      reload();
    } catch (e) {
      toast("error", errorText(e));
    }
  }
  const owners = only ? [only] : ["clinician", "coordinator"];
  return (
    <div className="stack">
      {owners.map((owner) => {
        const items = d.readiness_items.filter((i) => i.owner_role === owner);
        const open = items.filter((i) => i.status !== "DONE" && i.status !== "NA").length;
        const note = owner === "coordinator" && !d.handover_pending && d.status === "ADMITTED"
          ? "Opens for the care coordinator after the doctor approves discharge."
          : owner === "clinician" && d.handover_pending ? "Locked: the doctor approved discharge." : null;
        return (
          <div key={owner}>
            <h3 style={{ margin: "4px 0" }}>{OWNER[owner]}'s items <span className="muted">({items.length - open} of {items.length} done)</span></h3>
            {note && <p className="muted" style={{ margin: "0 0 4px" }}>{note}</p>}
            <ul className="checklist">
              {items.map((i) => (
                <li key={i.item_key}>
                  <StatusChip status={i.status} label={i.status === "DONE" ? "Done" : i.status === "NA" ? "N/A" : "Open"} />
                  <span className="grow">{i.label}
                    {ITEM_HELP[i.item_key] && <span className="cell-sub">{ITEM_HELP[i.item_key]}</span>}
                    {i.done_by && <span className="cell-sub">{i.status === "NA" ? "Marked N/A" : "Done"} by {i.done_by}{i.done_at ? ` · ${dateTime(i.done_at)}` : ""}</span>}
                  </span>
                  {canTickItem(user?.role, i, d) && (
                    <span className="item-actions">
                      {i.status === "DONE" || i.status === "NA"
                        ? <button className="btn small ghost" onClick={() => setItem(i.item_key, "NOT_STARTED")}>Undo</button>
                        : <><button className="btn small" onClick={() => setItem(i.item_key, "DONE")}>Mark done</button>
                          <button className="btn small ghost" onClick={() => setItem(i.item_key, "NA")}>N/A</button></>}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
