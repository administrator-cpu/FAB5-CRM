import React, { useEffect, useRef, useState } from "react";
import { Ban, CheckCheck, Loader2, Send, X } from "lucide-react";
import { handleRequest } from "../../Services/handleRequest";
import { maintenanceMailService } from "../../Services/maintenanceMailService";

// Cancelled / Completed mail for one sent maintenance mail: the user writes the subject, sees who gets it and
// the mail itself (the server's rendering, with the original maintenance mail quoted below), and sends it.

const FROM = "FAB5 Network <crm@fab5network.com>";
const focusRing = "focus:outline-none focus-visible:ring-2 focus-visible:ring-[#6c5ce7] focus-visible:ring-offset-2";
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const formatDateTime = (value) => new Date(value).toLocaleString("en-IN", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true,
});

const KIND = {
  Cancelled: { title: "Cancellation mail", Icon: Ban, tone: "bg-amber-50 text-amber-700", prefix: "Maintenance Postponed" },
  Completed: { title: "Completion mail", Icon: CheckCheck, tone: "bg-emerald-50 text-emerald-700", prefix: "Maintenance Completed" },
};

const MaintenanceFollowUp = ({ send, type, onClose, onSent }) => {
  const ref = useRef(null);
  const latest = useRef(0);
  const subjectRef = useRef(null);
  // Starts as "Maintenance Postponed: FAB001" / "Maintenance Completed: FAB001"; the user can change it.
  // Older sends have no Change ID, so their own subject stands in.
  const suggested = `${KIND[type].prefix}: ${send.changeId || send.subject}`;
  const [subject, setSubject] = useState(suggested);
  const [viewing, setViewing] = useState(null);
  const [sheet, setSheet] = useState(null);
  const [problem, setProblem] = useState(null);
  const [rendering, setRendering] = useState(false);
  const [sending, setSending] = useState(false);
  const { title, Icon, tone } = KIND[type];

  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    subjectRef.current?.focus();
    return () => dialog.close();
  }, []);

  // The mail is rendered by the server shortly after the last change.
  useEffect(() => {
    const id = ++latest.current;
    const timer = setTimeout(() => {
      setRendering(true);
      maintenanceMailService.followUpPreview(send._id, { type, subject, customer: viewing })
        .then((data) => { if (id === latest.current) { setSheet(data); setProblem(null); } })
        .catch((error) => { if (id === latest.current) setProblem(error.response?.data?.message || "Couldn't load the mail"); })
        .finally(() => { if (id === latest.current) setRendering(false); });
    }, sheet ? 300 : 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [send._id, type, subject, viewing]);

  const close = () => { if (!sending) onClose(); };
  const recipients = sheet?.recipients || [];
  const shownCustomer = recipients.find((r) => r.customer === viewing)?.customer || recipients[0]?.customer;
  const cc = sheet?.cc || [];
  const canSend = Boolean(sheet) && !problem && !sheet.ccError && subject.trim() && !sending;

  const submit = async (e) => {
    e.preventDefault();
    if (!canSend) return;
    setSending(true);
    const data = await handleRequest(() => maintenanceMailService.followUpSend(send._id, { type, subject }), "Mail sent");
    setSending(false);
    if (data) onSent(data);
  };

  return (
    <dialog ref={ref} aria-labelledby="mm-followup-title" onCancel={(e) => { e.preventDefault(); close(); }}
      onClick={(e) => { if (e.target === ref.current) close(); }}
      className="m-auto w-[calc(100%-2rem)] max-w-3xl rounded-2xl bg-white p-0 shadow-xl backdrop:bg-black/60">
      <form onSubmit={submit} className="flex max-h-[calc(100vh-3rem)] flex-col">
        <div className="flex items-start gap-3 border-b border-[#efebf8] px-6 pb-4 pt-5">
          <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${tone}`}><Icon size={19} /></span>
          <div className="min-w-0 flex-1">
            <h3 id="mm-followup-title" className="text-[17px] font-bold text-[#1a1b21]">
              {title}{send.changeId ? ` for ${send.changeId}` : ""}
            </h3>
            <p className="mt-0.5 truncate text-[13px] text-[#6b6785]">
              To everyone who got “{send.subject}”, with that mail quoted below.
            </p>
          </div>
          <button type="button" onClick={close} aria-label="Close" className={`rounded-lg p-1.5 text-[#8a86a3] hover:bg-[#f6f3fd] hover:text-[#1a1b21] ${focusRing}`}>
            <X size={18} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <label className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-[#4b4863]">Subject</span>
            <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} ref={subjectRef} required
              placeholder={suggested}
              className="w-full rounded-lg border border-[#e4def2] bg-white px-3 py-2 text-[14px] text-[#1a1b21] placeholder:text-[#a39fb8] focus:outline-none focus-visible:border-[#6c5ce7] focus-visible:ring-2 focus-visible:ring-[#6c5ce7]/25" />
          </label>

          {problem ? (
            <p className="mt-5 rounded-xl bg-red-50 px-4 py-3 text-[14px] text-red-800">{problem}</p>
          ) : (
            <section aria-label="Mail" className="mt-5 overflow-hidden rounded-xl border border-[#e4def2]">
              <dl className="divide-y divide-[#efebf8] text-[13px]">
                <div className="flex items-center gap-4 px-4 py-2.5">
                  <dt className="w-14 shrink-0 text-[#8a86a3]">From</dt>
                  <dd className="truncate text-[#4b4863]">{FROM}</dd>
                </div>
                <div className="flex items-start gap-4 px-4 py-2.5">
                  <dt className="w-14 shrink-0 pt-1 text-[#8a86a3]">To</dt>
                  <dd className="flex min-w-0 flex-wrap gap-1.5">
                    {!sheet && <span className="pt-1 text-[#a39fb8]">Loading…</span>}
                    {recipients.map((r) => {
                      const active = r.customer === shownCustomer;
                      return (
                        <button key={r.customer} type="button" onClick={() => setViewing(r.customer)} aria-pressed={active}
                          title={`${r.email}: ${r.circuits.map((c) => c.fabCircuitId).join(", ")}`}
                          className={`rounded-full px-3 py-1 text-[13px] transition ${focusRing} ${active ? "bg-[#1a1b21] text-white" : "bg-[#f1edfc] text-[#4b4863] hover:bg-[#e6e0fa]"}`}>
                          {r.customerName} <span className={active ? "text-white/70" : "text-[#8a86a3]"}>{r.email}</span>
                        </button>
                      );
                    })}
                  </dd>
                </div>
                <div className="flex items-start gap-4 px-4 py-2.5">
                  <dt className="w-14 shrink-0 text-[#8a86a3]">CC</dt>
                  <dd className="min-w-0 break-words text-[#4b4863]">
                    {sheet?.ccError
                      ? <span className="text-red-700">{sheet.ccError}</span>
                      : cc.length ? cc.join(", ") : <span className="text-[#b45309]">No CC set on the server, so there's no copy for our records</span>}
                  </dd>
                </div>
                <div className="flex items-center gap-4 px-4 py-2.5">
                  <dt className="w-14 shrink-0 text-[#8a86a3]">Subject</dt>
                  <dd className="min-w-0 flex-1 break-words">
                    {subject.trim()
                      ? <span className="text-[15px] font-semibold text-[#1a1b21]">{subject.trim()}</span>
                      : <span className="text-[#a39fb8]">Fill in the subject above</span>}
                  </dd>
                </div>
              </dl>
              <div className="relative border-t border-[#efebf8] bg-[#fbfaff]">
                {rendering && <Loader2 size={15} className="absolute right-4 top-3 animate-spin text-[#a39fb8]" aria-label="Updating preview" />}
                {/* allow-same-origin: a fully sandboxed frame isn't painted inside a modal dialog in Chromium. Scripts stay blocked. */}
                <iframe title="Mail as the customer will see it" sandbox="allow-same-origin" srcDoc={sheet?.html || ""} className="block h-[46vh] min-h-[300px] w-full" />
              </div>
            </section>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#efebf8] px-6 py-4">
          <p className="text-[13px] text-[#6b6785]">
            {sheet?.followUpUntil ? `Can be sent until ${formatDateTime(sheet.followUpUntil)}` : ""}
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={close} disabled={sending}
              className={`rounded-lg border border-[#e4def2] bg-white px-4 py-2 text-[14px] font-semibold text-[#4b4863] hover:text-[#1a1b21] disabled:opacity-40 ${focusRing}`}>
              Close
            </button>
            <button type="submit" disabled={!canSend}
              className={`inline-flex items-center gap-2 rounded-lg bg-[#1a1b21] px-5 py-2 text-[14px] font-semibold text-white transition hover:bg-black disabled:opacity-35 ${focusRing}`}>
              {sending ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
              {sending ? "Sending…" : `Send ${plural(recipients.length, "mail")}`}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
};

export default MaintenanceFollowUp;
