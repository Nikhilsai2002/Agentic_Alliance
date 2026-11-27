import { errorText, put } from "../api";
import { useAuth } from "../auth";
import { dateTime } from "../format";
import type { EncounterDetail, ReadinessItem } from "../types";
import { StatusChip, useToast } from "./ui";

const OWNER: Record<string, string> = { clinician: "Doctor", coordinator: "Care coordinator" };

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
