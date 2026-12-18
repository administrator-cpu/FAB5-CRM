import React, { useEffect, useMemo, useRef, useState } from "react";
import { Navigate, useBlocker, useNavigate } from "react-router-dom";
import { useAuth } from "../../Context/AuthContext";
import { ArrowLeft, CheckCircle2, History, KeyRound, PenLine, Loader2, LogOut, RotateCcw, Search, Send, XCircle } from "lucide-react";
import { handleRequest } from "../../Services/handleRequest";
import { maintenanceMailService } from "../../Services/maintenanceMailService";
import ConfirmDialog from "../Utils/ConfirmDialog";
import MaintenanceMailHistory from "./MaintenanceMailHistory";
import MaintenanceMailAccess from "./MaintenanceMailAccess";

// Planned-maintenance mail: paste the telco LSIs the vendor says are affected, see whose circuits they are,
// fill in the maintenance details, and send every customer their own mail. The sheet on the right is the
// server's rendering of that mail, refreshed as the form changes.

const FROM = "FAB5 Network <crm@fab5network.com>";
const EMPTY = {
  scheduledDate: "", windowStart: "", windowEnd: "", activity: "",
  benefit: "", impact: "", downtimeHours: "", downtimeMins: "",
};
const REQUIRED = {
  windowStart: "window start", windowEnd: "window end", scheduledDate: "scheduled date",
  activity: "activity", benefit: "benefit of change", impact: "impact",
};

const field = "w-full rounded-lg border border-[#e4def2] bg-white px-3 py-2 text-[14px] text-[#1a1b21] placeholder:text-[#a39fb8] focus:outline-none focus-visible:border-[#6c5ce7] focus-visible:ring-2 focus-visible:ring-[#6c5ce7]/25";
const focusRing = "focus:outline-none focus-visible:ring-2 focus-visible:ring-[#6c5ce7] focus-visible:ring-offset-2";

const toIso = (local) => (local ? new Date(local).toISOString() : "");
const parseLsis = (text) => text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const Field = ({ label, hint, className = "", children }) => (
  <label className={`flex flex-col gap-1.5 ${className}`}>
    <span className="text-[13px] font-medium text-[#4b4863]">{label}</span>
    {children}
    {hint && <span className="text-[12px] text-[#8a86a3]">{hint}</span>}
  </label>
);

const hoursAndMinutes = (minutes) => `${Math.floor(minutes / 60)} hrs ${minutes % 60} minutes`;
// Length of the maintenance window in minutes; 0 when it ends before it starts, null while either end is missing.
const minutesBetween = (start, end) => {
  if (!start || !end) return null;
  const minutes = Math.round((new Date(end) - new Date(start)) / 60000);
  return Number.isNaN(minutes) ? null : Math.max(0, minutes);
};
// The downtime boxes filled with the whole window, or emptied when there is no window yet.
const downtimeOf = (minutes) => (minutes > 0
  ? { downtimeHours: String(Math.floor(minutes / 60)), downtimeMins: String(minutes % 60) }
  : { downtimeHours: "", downtimeMins: "" });
// Minutes from the two boxes; null when both are empty.
const downtimeMinutesOf = ({ downtimeHours, downtimeMins }) => (String(downtimeHours).trim() === "" && String(downtimeMins).trim() === ""
  ? null
  : (parseInt(downtimeHours, 10) || 0) * 60 + (parseInt(downtimeMins, 10) || 0));

// The circuits found, one group per customer, since each group becomes one mail.
const groupByCustomer = (results) => {
  const groups = new Map();
  results.forEach(({ connections }) => connections.forEach((c) => {
    const key = c.customer?._id || "hidden";
    if (!groups.has(key)) groups.set(key, { key, customer: c.customer, circuits: [] });
    groups.get(key).circuits.push(c);
  }));
  return [...groups.values()];
};

function MaintenanceMail({ isAdmin }) {
  const [lsiText, setLsiText] = useState("");
  const [results, setResults] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [finding, setFinding] = useState(false);
  const [subject, setSubject] = useState("");
  const [details, setDetails] = useState(EMPTY);
  // Once the downtime is typed in, it stops following the window.
  const [downtimeEdited, setDowntimeEdited] = useState(false);
  const [sheet, setSheet] = useState({ html: "", recipients: [] });
  const [viewing, setViewing] = useState(null);
  const [rendering, setRendering] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState(null);
  const [view, setView] = useState("compose"); // "compose" | "history"
  const [managingAccess, setManagingAccess] = useState(false);
  const latest = useRef(0);
  const navigate = useNavigate();
  // What the form held when it was last sent; anything typed since then is unsaved.
  const [sentDraft, setSentDraft] = useState(null);
  const draft = JSON.stringify({ lsiText, subject, details });
  const dirty = (Boolean(lsiText.trim() || subject.trim()) || Object.values(details).some((v) => String(v).trim()))
    && draft !== sentDraft;

  // Leaving with an unsent mail (back button, sidebar, browser back) asks first.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const set = (key) => (e) => setValue(key, e.target.value);
  const setValue = (key, value) => setDetails((d) => {
    const next = {
      ...d, [key]: value,
      // The scheduled date follows the window start until it is changed by hand.
      ...(key === "windowStart" && (!d.scheduledDate || d.scheduledDate === d.windowStart) && { scheduledDate: value }),
    };
    // The downtime follows the window until it is changed by hand to something else.
    const following = !downtimeEdited || downtimeMinutesOf(d) === minutesBetween(d.windowStart, d.windowEnd);
    if (following && (key === "windowStart" || key === "windowEnd")) {
      return { ...next, ...downtimeOf(minutesBetween(next.windowStart, next.windowEnd)) };
    }
    return next;
  });
  const setDowntime = (key) => (e) => {
    setDowntimeEdited(true);
    setDetails((d) => ({ ...d, [key]: e.target.value.replace(/\D/g, "").slice(0, key === "downtimeMins" ? 2 : 4) }));
  };
  const resetDowntime = () => {
    setDowntimeEdited(false);
    setDetails((d) => ({ ...d, ...downtimeOf(minutesBetween(d.windowStart, d.windowEnd)) }));
  };

  const find = async () => {
    const lsis = parseLsis(lsiText);
    if (!lsis.length) return;
    setFinding(true);
    const data = await handleRequest(() => maintenanceMailService.lookup(lsis), "Circuits found");
    setFinding(false);
    if (!data) return;
    setResults(data.results);
    setSelected(new Set(data.results.flatMap((r) => r.connections.filter((c) => !c.problem).map((c) => c._id))));
    setOutcome(null);
  };

  const toggle = (id) => setSelected((s) => {
    const next = new Set(s);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const payload = useMemo(() => {
    const { downtimeHours, downtimeMins, ...rest } = details;
    return {
      subject,
      connectionIds: [...selected],
      details: {
        ...rest,
        scheduledDate: toIso(details.scheduledDate), windowStart: toIso(details.windowStart), windowEnd: toIso(details.windowEnd),
        downtimeMinutes: downtimeMinutesOf({ downtimeHours, downtimeMins }),
      },
    };
  }, [subject, selected, details]);

  // Live preview: the server renders the draft shortly after the last change.
  useEffect(() => {
    const id = ++latest.current;
    const timer = setTimeout(() => {
      setRendering(true);
      maintenanceMailService.preview({ ...payload, draft: true, customer: viewing })
        .then((data) => { if (id === latest.current) setSheet(data); })
        .catch(() => {})
        .finally(() => { if (id === latest.current) setRendering(false); });
    }, 350);
    return () => clearTimeout(timer);
  }, [payload, viewing]);

  const recipients = sheet.recipients || [];
  const shownCustomer = recipients.find((r) => r.customer === viewing)?.customer || recipients[0]?.customer;
  const windowMinutes = minutesBetween(details.windowStart, details.windowEnd);
  const downtimeMinutes = downtimeMinutesOf(details);
  const downtimeProblem = downtimeMinutes === null || !windowMinutes ? null
    : downtimeMinutes < 1 ? "Downtime has to be at least 1 minute"
    : Number(details.downtimeMins) > 59 ? "Minutes go up to 59"
    : downtimeMinutes > windowMinutes ? `Can't be longer than the window (${hoursAndMinutes(windowMinutes)})`
    : null;
  const missing = [
    !subject.trim() && "subject",
    ...Object.entries(REQUIRED).filter(([key]) => String(details[key]).trim() === "").map(([, label]) => label),
    downtimeMinutes === null && "downtime",
  ].filter(Boolean);
  const cc = sheet.cc || [];
  const canSend = selected.size > 0 && missing.length === 0 && !downtimeProblem && windowMinutes > 0 && !sheet.ccError;

  const send = async () => {
    setSending(true);
    const data = await handleRequest(() => maintenanceMailService.send(payload));
    setSending(false);
    setConfirming(false);
    if (data) { setOutcome(data); setSentDraft(draft); }
  };

  const groups = results ? groupByCustomer(results) : [];
  const notFound = (results || []).filter((r) => !r.connections.length).map((r) => r.lsi);
  const lsiCount = parseLsis(lsiText).length;
  const span = windowMinutes === null ? null
    : windowMinutes === 0 ? "The window has to end after it starts"
    : `The window is ${hoursAndMinutes(windowMinutes)}`;
  const downtimeDiffers = windowMinutes > 0 && downtimeMinutes !== windowMinutes;

  return (
    <div className="h-screen min-w-0 flex-1 overflow-y-auto bg-[#f6f3fd] px-5 pb-10 pt-6 lg:px-8">
      <header>
        {/* From History, back goes to the mail being written; from the mail, to the dashboard. */}
        <button type="button" onClick={() => (view === "history" ? setView("compose") : navigate("/dashboard"))}
          className={`-ml-2 mb-2 inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[13px] font-medium text-[#6b6785] transition hover:bg-[#ece7fb] hover:text-[#1a1b21] ${focusRing}`}>
          <ArrowLeft size={15} /> {view === "history" ? "Planned maintenance mail" : "Dashboard"}
        </button>
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="max-w-[68ch]">
            <h1 className="text-[22px] font-semibold leading-tight text-[#1a1b21]">
              {view === "history" ? "Sent maintenance mails" : "Planned maintenance mail"}
            </h1>
            <p className="mt-1.5 text-[14px] leading-relaxed text-[#6b6785]">
              {view === "history"
                ? "Every maintenance mail sent from the CRM: when, by whom, and which customers got it."
                : "Tell customers which of their circuits a vendor's maintenance will take down. Each customer gets their own mail."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {isAdmin && (
              <button type="button" onClick={() => setManagingAccess(true)}
                className={`inline-flex items-center gap-2 rounded-lg border border-[#e4def2] bg-white px-4 py-2 text-[14px] font-semibold text-[#4b4863] transition hover:border-[#cfc6f5] hover:text-[#1a1b21] ${focusRing}`}>
                <KeyRound size={15} /> Access
              </button>
            )}
            <button type="button" onClick={() => setView(view === "history" ? "compose" : "history")}
              className={`inline-flex items-center gap-2 rounded-lg border border-[#e4def2] bg-white px-4 py-2 text-[14px] font-semibold text-[#4b4863] transition hover:border-[#cfc6f5] hover:text-[#1a1b21] ${focusRing}`}>
              {view === "history" ? <><PenLine size={15} /> Back to the mail</> : <><History size={15} /> History</>}
            </button>
          </div>
        </div>
        {managingAccess && <MaintenanceMailAccess onClose={() => setManagingAccess(false)} />}
      </header>

      {view === "history" ? <MaintenanceMailHistory /> : (<>
      {outcome && (
        <section aria-live="polite" className="mt-5 rounded-xl border border-[#e4def2] bg-white px-5 py-4">
          <p className="text-[15px] font-semibold text-[#1a1b21]">{outcome.message}</p>
          <ul className="mt-2 flex flex-col gap-1.5 text-[13px]">
            {outcome.recipients.map((r) => (
              <li key={r.email + r.customerName} className="flex flex-wrap items-center gap-x-2">
                {r.status === "Sent"
                  ? <CheckCircle2 size={15} className="text-emerald-600" aria-label="Sent" />
                  : <XCircle size={15} className="text-red-600" aria-label="Failed" />}
                <span className="font-medium text-[#1a1b21]">{r.customerName}</span>
                <span className="text-[#6b6785]">{r.email}</span>
                {r.error && <span className="basis-full pl-6 text-red-700">{r.error}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="mt-6 grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="flex min-w-0 flex-col gap-9">
          <section aria-labelledby="mm-affected">
            <h2 id="mm-affected" className="text-[16px] font-semibold text-[#1a1b21]">Who's affected</h2>
            <p className="mt-1 text-[13px] text-[#6b6785]">Paste the LSIs from the vendor's mail, one per line or separated by commas.</p>
            <textarea value={lsiText} onChange={(e) => setLsiText(e.target.value)} rows={4} spellCheck={false}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) find(); }}
              aria-label="Affected LSIs" placeholder={"14-ABCD-1234\n14-ABCD-5678"}
              className={`${field} mt-3 resize-y font-mono text-[13px] leading-6`} />
            <div className="mt-2.5 flex items-center justify-between gap-3">
              <span className="text-[12px] text-[#8a86a3]">{lsiCount ? `${plural(lsiCount, "LSI")} · Ctrl + Enter to find` : ""}</span>
              <button type="button" onClick={find} disabled={finding || !lsiCount}
                className={`inline-flex items-center gap-2 rounded-lg bg-[#6c5ce7] px-4 py-2 text-[14px] font-semibold text-white transition hover:bg-[#5a4bd4] disabled:opacity-40 ${focusRing}`}>
                {finding ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
                Find circuits
              </button>
            </div>

            {results && (
              <div className="mt-5 flex flex-col gap-3">
                {groups.length === 0 && <p className="text-[14px] text-[#6b6785]">None of these LSIs are in the CRM.</p>}
                {groups.map(({ key, customer, circuits }) => {
                  const chosen = circuits.filter((c) => selected.has(c._id)).length;
                  return (
                    <div key={key} className={`rounded-xl border bg-white transition-colors ${chosen ? "border-[#cfc6f5]" : "border-[#e4def2]"}`}>
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-4 pt-3">
                        <p className="text-[14px] font-semibold text-[#1a1b21]">{customer?.name || "Other customers"}</p>
                        <p className="text-[12px] text-[#8a86a3]">{customer ? (chosen ? `Mail to ${customer.email}` : "Not mailed") : "Not yours to mail"}</p>
                      </div>
                      <ul className="px-2 pb-2 pt-1.5">
                        {circuits.map((c) => (
                          <li key={c._id}>
                            <label className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-lg px-2 py-1.5 ${c.problem ? "cursor-not-allowed" : "cursor-pointer hover:bg-[#f6f3fd]"}`}>
                              <input type="checkbox" checked={selected.has(c._id)} disabled={Boolean(c.problem)} onChange={() => toggle(c._id)}
                                className="h-4 w-4 accent-[#6c5ce7]" />
                              <span className={`font-mono text-[13px] ${c.problem ? "text-[#a39fb8]" : "text-[#1a1b21]"}`}>{c.telecoCircuitId}</span>
                              {c.fabCircuitId && <span className={`font-mono text-[13px] ${c.problem ? "text-[#a39fb8]" : "text-[#6c5ce7]"}`}>{c.fabCircuitId}</span>}
                              {c.problem && <span className="basis-full pl-7 text-[12px] text-[#b45309] sm:ml-auto sm:basis-auto sm:pl-0">{c.problem}</span>}
                            </label>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
                {notFound.length > 0 && (
                  <p className="text-[13px] text-[#b45309]">
                    Not in the CRM: <span className="font-mono">{notFound.join(", ")}</span>
                  </p>
                )}
              </div>
            )}
          </section>

          <section aria-labelledby="mm-details">
            <h2 id="mm-details" className="text-[16px] font-semibold text-[#1a1b21]">What's happening</h2>
            <p className="mt-1 text-[13px] text-[#6b6785]">From the vendor's notice. Times are in IST.</p>
            {sheet.changeId && (
              <p className="mt-3 text-[13px] text-[#6b6785]">
                Change ID <span className="font-mono font-semibold text-[#1a1b21]">{sheet.changeId}</span>
                <span className="text-[#8a86a3]"> · given to this maintenance when it's sent</span>
              </p>
            )}
            <div className="mt-4 grid gap-x-4 gap-y-4 sm:grid-cols-2">
              <Field label="Subject" className="sm:col-span-2">
                <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200}
                  placeholder="Planned maintenance on 16 Dec 2026" className={field} />
              </Field>
              <Field label="Window starts">
                <input type="datetime-local" value={details.windowStart} onChange={set("windowStart")} className={field} />
              </Field>
              <Field label="Window ends" hint={span}>
                <input type="datetime-local" value={details.windowEnd} onChange={set("windowEnd")} min={details.windowStart} className={field} />
              </Field>
              <Field label="Scheduled date" hint="Usually when the window starts">
                <input type="datetime-local" value={details.scheduledDate} onChange={set("scheduledDate")} className={field} />
              </Field>
              <div role="group" aria-labelledby="mm-downtime" className="flex flex-col gap-1.5">
                <span id="mm-downtime" className="text-[13px] font-medium text-[#4b4863]">Downtime</span>
                <div className="flex items-center gap-2">
                  <input value={details.downtimeHours} onChange={setDowntime("downtimeHours")} inputMode="numeric" aria-label="Downtime hours"
                    placeholder="0" aria-invalid={Boolean(downtimeProblem)} className={`${field} w-20 text-right`} />
                  <span className="text-[13px] text-[#6b6785]">hrs</span>
                  <input value={details.downtimeMins} onChange={setDowntime("downtimeMins")} inputMode="numeric" aria-label="Downtime minutes"
                    placeholder="0" aria-invalid={Boolean(downtimeProblem)} className={`${field} w-20 text-right`} />
                  <span className="text-[13px] text-[#6b6785]">min</span>
                </div>
                {downtimeProblem
                  ? <span className="text-[12px] text-red-700">{downtimeProblem}</span>
                  : downtimeEdited && downtimeDiffers
                    ? (
                      <span className="flex flex-wrap items-center gap-x-2 text-[12px] text-[#8a86a3]">
                        Part of the window
                        <button type="button" onClick={resetDowntime}
                          className={`inline-flex items-center gap-1 rounded font-medium text-[#6c5ce7] hover:text-[#5a4bd4] ${focusRing}`}>
                          <RotateCcw size={12} /> Use the whole window
                        </button>
                      </span>
                    )
                    : <span className="text-[12px] text-[#8a86a3]">The whole window, unless you change it</span>}
              </div>
              <Field label="Impact" className="sm:col-span-2">
                <input value={details.impact} onChange={set("impact")} maxLength={500} placeholder="Service Affecting" className={field} />
              </Field>
              <Field label="Activity" className="sm:col-span-2">
                <input value={details.activity} onChange={set("activity")} maxLength={500} placeholder="LC0 card reset / replacement" className={field} />
              </Field>
              <Field label="Benefit of change" className="sm:col-span-2">
                <input value={details.benefit} onChange={set("benefit")} maxLength={500} placeholder="Alarm clears after the activity" className={field} />
              </Field>
            </div>
          </section>
        </div>

        <section aria-label="Mail" className="min-w-0 overflow-hidden rounded-2xl border border-[#e4def2] bg-white shadow-[0_28px_60px_-40px_rgba(76,57,180,0.45)] lg:sticky lg:top-6">
          <dl className="divide-y divide-[#efebf8] text-[13px]">
            <div className="flex items-center gap-4 px-5 py-2.5">
              <dt className="w-14 shrink-0 text-[#8a86a3]">From</dt>
              <dd className="truncate text-[#4b4863]">{FROM}</dd>
            </div>
            <div className="flex items-start gap-4 px-5 py-2.5">
              <dt className="w-14 shrink-0 pt-1 text-[#8a86a3]">To</dt>
              <dd className="flex min-w-0 flex-wrap gap-1.5">
                {recipients.length === 0 && <span className="pt-1 text-[#a39fb8]">Customers appear here once you find their circuits</span>}
                {recipients.map((r) => {
                  const active = r.customer === shownCustomer;
                  return (
                    <button key={r.customer} type="button" onClick={() => setViewing(r.customer)} aria-pressed={active}
                      title={`${r.email}: ${plural(r.circuits.length, "circuit")}`}
                      className={`rounded-full px-3 py-1 text-[13px] transition ${focusRing} ${active ? "bg-[#1a1b21] text-white" : "bg-[#f1edfc] text-[#4b4863] hover:bg-[#e6e0fa]"}`}>
                      {r.customerName}
                    </button>
                  );
                })}
              </dd>
            </div>
            <div className="flex items-start gap-4 px-5 py-2.5">
              <dt className="w-14 shrink-0 text-[#8a86a3]">CC</dt>
              <dd className="min-w-0 text-[#4b4863]">
                {sheet.ccError
                  ? <span className="text-red-700">{sheet.ccError}</span>
                  : cc.length
                    ? <span className="break-words">{cc.join(", ")}</span>
                    : <span className="text-[#b45309]">No CC set on the server (MAINTENANCE_EMAIL_CC), so there's no copy for our records</span>}
              </dd>
            </div>
            <div className="flex items-center gap-4 px-5 py-3">
              <dt className="w-14 shrink-0 text-[#8a86a3]">Subject</dt>
              <dd className="min-w-0 flex-1 break-words">
                {subject.trim()
                  ? <span className="text-[16px] font-semibold text-[#1a1b21]">{subject.trim()}</span>
                  : <span className="text-[14px] text-[#a39fb8]">Fill in the subject on the left</span>}
              </dd>
            </div>
          </dl>

          <div className="relative border-t border-[#efebf8] bg-[#fbfaff]">
            {rendering && <Loader2 size={15} className="absolute right-4 top-3 animate-spin text-[#a39fb8]" aria-label="Updating preview" />}
            <iframe title="Mail as the customer will see it" sandbox="" srcDoc={sheet.html}
              className="block h-[calc(100vh-340px)] min-h-[380px] w-full" />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#efebf8] px-5 py-3.5">
            <p className="max-w-[46ch] text-[13px] text-[#6b6785]">
              {sheet.ccError
                ? "Fix the CC setting on the server before sending."
                : !selected.size
                ? "Find the affected circuits to choose who gets this mail."
                : missing.length
                  ? `Still to fill in: ${missing.join(", ")}.`
                  : `${plural(recipients.length, "customer")}, each with their own mail.`}
            </p>
            <button type="button" disabled={!canSend} onClick={() => setConfirming(true)}
              className={`inline-flex items-center gap-2 rounded-lg bg-[#1a1b21] px-5 py-2.5 text-[14px] font-semibold text-white transition hover:bg-black disabled:opacity-35 ${focusRing}`}>
              <Send size={15} /> Send {plural(recipients.length || 0, "mail")}
            </button>
          </div>
        </section>
      </div>
      </>)}

      {blocker.state === "blocked" && (
        <ConfirmDialog icon={<LogOut size={20} />} tone="danger" title="Leave without sending?"
          confirmLabel="Leave page" busyLabel="Leaving…" onClose={() => blocker.reset()} onConfirm={() => blocker.proceed()}>
          <p>This page has unsaved changes. What you've filled in for the maintenance mail will be lost.</p>
        </ConfirmDialog>
      )}

      {confirming && (
        <ConfirmDialog icon={<Send size={20} />} title={`Send ${plural(recipients.length, "mail")}?`}
          confirmLabel={`Send ${plural(recipients.length, "mail")}`} busyLabel="Sending…" busy={sending}
          onClose={() => setConfirming(false)} onConfirm={send}>
          <p>Each customer gets the mail with only their own circuits, from crm@fab5network.com.</p>
          <p className="mt-2">{cc.length ? <>Every mail is copied to <span className="font-medium text-[#1a1b21]">{cc.join(", ")}</span>.</> : "No CC is set, so we won't get a copy."}</p>
          <ul className="mt-3 flex max-h-48 flex-col gap-1.5 overflow-y-auto rounded-xl bg-[#f6f3fd] p-3 text-[13px]">
            {recipients.map((r) => (
              <li key={r.customer}>
                <span className="font-semibold text-[#1a1b21]">{r.customerName}</span>{" "}
                <span className="text-[#6b6785]">{r.email}</span>
                <span className="block font-mono text-[12px] text-[#6c5ce7]">{r.circuits.map((c) => c.fabCircuitId).join(", ")}</span>
              </li>
            ))}
          </ul>
        </ConfirmDialog>
      )}
    </div>
  );
}

// Admins, and users an admin gave access; anyone else opening the address goes back to the dashboard.
function AdminMaintenanceMail() {
  const { user } = useAuth();
  if (!user) return null;
  const isAdmin = user.role === "admin";
  return isAdmin || user.canSendMaintenanceMail ? <MaintenanceMail isAdmin={isAdmin} /> : <Navigate to="/dashboard" replace />;
}

export default AdminMaintenanceMail;
