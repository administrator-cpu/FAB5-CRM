import React, { useCallback, useEffect, useState } from "react";
import { Ban, CheckCheck, CheckCircle2, ChevronDown, Clock, Loader2, Mail, Users, Wrench, XCircle } from "lucide-react";
import { maintenanceMailService } from "../../Services/maintenanceMailService";
import MaintenanceFollowUp from "./MaintenanceFollowUp";

// Maintenance mails sent so far, newest first. Each send opens to show the customers it went to.

const formatDateTime = (value) => new Date(value).toLocaleString("en-IN", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true,
});
const formatWindow = (start, end) => (start && end ? `${formatDateTime(start)} to ${formatDateTime(end)}` : null);
const formatTime = (value) => new Date(value).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
const formatDay = (value) => new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
// "21 Dec, 12:00 am – 7:00 am", or both dates when the window runs past midnight.
const formatShortWindow = (start, end) => {
  if (!start || !end) return null;
  return new Date(start).toDateString() === new Date(end).toDateString()
    ? `${formatDay(start)}, ${formatTime(start)} – ${formatTime(end)}`
    : `${formatDay(start)}, ${formatTime(start)} – ${formatDay(end)}, ${formatTime(end)}`;
};
const formatDowntime = (minutes) => (minutes > 0 ? `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m down` : null);
// Where the maintenance stands now: upcoming, underway or over.
const phaseOf = (send, now) => {
  if (!send.windowStart || !send.windowEnd) return null;
  if (now < new Date(send.windowStart)) return { label: "Upcoming", tone: "bg-sky-50 text-sky-800" };
  if (now <= new Date(send.windowEnd)) return { label: "Underway", tone: "bg-violet-100 text-violet-800" };
  return { label: "Over", tone: "bg-[#f1eff7] text-[#6b6785]" };
};
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const focusRing = "focus:outline-none focus-visible:ring-2 focus-visible:ring-[#6c5ce7] focus-visible:ring-offset-2";

const StatusIcon = ({ status }) => (status === "Sent"
  ? <CheckCircle2 size={15} className="shrink-0 text-emerald-600" aria-label="Sent" />
  : <XCircle size={15} className="shrink-0 text-red-600" aria-label={status} />);

// Cancel / Completed buttons on a send; once a follow-up went out, what it was instead.
const FollowUpActions = ({ send, onChoose }) => {
  const done = send.followUp?.state === "Done" && send.followUp.recipients.some((r) => r.status === "Sent");
  if (done) {
    const Icon = send.followUp.type === "Cancelled" ? Ban : CheckCheck;
    return (
      <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-semibold ${send.followUp.type === "Cancelled" ? "bg-amber-50 text-amber-800" : "bg-emerald-50 text-emerald-800"}`}>
        <Icon size={14} /> {send.followUp.type} mail sent
      </span>
    );
  }
  const blocked = send.followUpBlocked;
  const until = send.followUpUntil && !blocked ? `Available until ${formatDateTime(send.followUpUntil)}` : blocked;
  const button = "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] font-semibold transition disabled:cursor-not-allowed disabled:border-[#efebf8] disabled:bg-[#faf9fd] disabled:text-[#b9b5cc]";
  return (
    <div className="flex items-center gap-2" title={until || undefined}>
      <button type="button" disabled={Boolean(blocked)} onClick={() => onChoose("Cancelled")} aria-label="Send cancellation mail"
        className={`${button} border-amber-200 bg-white text-amber-800 hover:bg-amber-50 ${focusRing}`}>
        <Ban size={14} /> Cancel
      </button>
      <button type="button" disabled={Boolean(blocked)} onClick={() => onChoose("Completed")} aria-label="Send completion mail"
        className={`${button} border-emerald-200 bg-white text-emerald-800 hover:bg-emerald-50 ${focusRing}`}>
        <CheckCheck size={14} /> Completed
      </button>
    </div>
  );
};

const Send = ({ send, onFollowUp }) => {
  const [open, setOpen] = useState(false);
  const failed = send.recipients.filter((r) => r.status !== "Sent").length;
  const sent = send.recipients.length - failed;
  const timeWindow = formatWindow(send.windowStart, send.windowEnd);
  const shortWindow = formatShortWindow(send.windowStart, send.windowEnd);
  const circuits = send.recipients.reduce((n, r) => n + r.circuits.length, 0);
  const phase = phaseOf(send, new Date());

  return (
    <li className="rounded-xl border border-[#e4def2] bg-white transition-shadow hover:shadow-[0_10px_30px_-22px_rgba(76,57,180,0.5)]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pr-4">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        className={`grid min-w-0 flex-1 grid-cols-1 items-center gap-x-6 gap-y-1.5 rounded-xl px-5 py-3.5 text-left hover:bg-[#fbfaff] md:grid-cols-[9rem_minmax(0,1fr)_6.5rem_1rem] xl:grid-cols-[9.5rem_minmax(0,1.5fr)_minmax(0,1.2fr)_minmax(0,0.8fr)_1rem] ${focusRing}`}>
        {/* Wide screens: one column each. Narrower: the window goes under the subject. */}
        <span className="text-[13px] text-[#6b6785] md:row-span-2 xl:row-span-1">
          <span className="block">{formatDateTime(send.sentAt)}</span>
          <span className="block text-[12px] text-[#8a86a3]">by {send.sentBy}</span>
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[14px] font-semibold text-[#1a1b21]">
            {send.changeId && <span className="mr-2 font-mono text-[#6c5ce7]">{send.changeId}</span>}
            {send.subject}
          </span>
          <span className="block truncate text-[12px] text-[#8a86a3]">{send.activity || "No activity given"}</span>
        </span>
        <span className="min-w-0 text-[13px] text-[#4b4863] md:col-start-2 md:row-start-2 xl:col-start-auto xl:row-start-auto">
          {shortWindow
            ? <>
              <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span>{shortWindow}</span>
                {phase && <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${phase.tone}`}>{phase.label}</span>}
              </span>
              {formatDowntime(send.downtimeMinutes) && <span className="block text-[12px] text-[#8a86a3]">{formatDowntime(send.downtimeMinutes)}</span>}
            </>
            : <span className="text-[#a39fb8]">No window</span>}
        </span>
        <span className="whitespace-nowrap text-[13px] text-[#4b4863] md:col-start-3 md:row-start-1 xl:col-start-auto xl:row-start-auto">
          <span className="block">
            {sent > 0 && plural(sent, "customer")}
            {failed > 0 && <span className={`${sent ? "ml-2 " : ""}font-medium text-red-700`}>{failed} failed</span>}
          </span>
          <span className="block text-[12px] text-[#8a86a3]">{plural(circuits, "circuit")}</span>
        </span>
        <ChevronDown size={16} className={`hidden text-[#8a86a3] transition-transform md:col-start-4 md:row-start-1 md:block xl:col-start-auto xl:row-start-auto ${open ? "rotate-180" : ""}`} />
      </button>
      {/* Same width on every row, so the columns line up. */}
      <span className="flex pl-5 md:w-[14.5rem] md:justify-end md:pl-0"><FollowUpActions send={send} onChoose={(type) => onFollowUp(send, type)} /></span>
      </div>

      {open && (
        <div className="border-t border-[#efebf8] px-5 pb-4 pt-3">
          <dl className="grid gap-x-4 gap-y-1 text-[13px] sm:grid-cols-[auto_1fr]">
            {timeWindow && <><dt className="text-[#8a86a3]">Window</dt><dd className="text-[#4b4863]">{timeWindow}</dd></>}
            {send.downtimeMinutes > 0 && <><dt className="text-[#8a86a3]">Downtime</dt><dd className="text-[#4b4863]">{Math.floor(send.downtimeMinutes / 60)} hrs {send.downtimeMinutes % 60} minutes</dd></>}
            {send.activity && <><dt className="text-[#8a86a3]">Activity</dt><dd className="text-[#4b4863]">{send.activity}</dd></>}
            <dt className="text-[#8a86a3]">CC</dt>
            <dd className="break-words text-[#4b4863]">{send.cc.length ? send.cc.join(", ") : "None"}</dd>
            {send.followUp && <>
              <dt className="text-[#8a86a3]">{send.followUp.type}</dt>
              <dd className="text-[#4b4863]">
                {send.followUp.state === "Sending" ? "Being sent" : `"${send.followUp.subject}", ${formatDateTime(send.followUp.sentAt)} by ${send.followUp.sentBy}`}
                {send.followUp.recipients.filter((r) => r.status !== "Sent").map((r) => (
                  <span key={r.email} className="block text-[12px] text-red-700">Not sent to {r.customerName} ({r.email}){r.error ? `: ${r.error}` : ""}</span>
                ))}
              </dd>
            </>}
          </dl>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="text-left text-[12px] text-[#8a86a3]">
                <tr><th className="py-1.5 pr-4 font-medium">Customer</th><th className="pr-4 font-medium">Mailed to</th><th className="pr-4 font-medium">Circuits</th><th className="font-medium">Result</th></tr>
              </thead>
              <tbody className="divide-y divide-[#efebf8]">
                {send.recipients.map((r) => (
                  <tr key={r.email + r.customerName} className="align-top">
                    <td className="py-2 pr-4 font-medium text-[#1a1b21]">{r.customerName}</td>
                    <td className="py-2 pr-4 break-all text-[#4b4863]">{r.email}</td>
                    <td className="py-2 pr-4 font-mono text-[12px] text-[#6c5ce7]">
                      {r.circuits.map((c) => <span key={c.fabCircuitId} className="block" title={`LSI ${c.telecoCircuitId}`}>{c.fabCircuitId}</span>)}
                    </td>
                    <td className="py-2">
                      <span className="flex items-center gap-1.5 text-[#4b4863]"><StatusIcon status={r.status} />{r.status}</span>
                      {r.error && <span className="mt-0.5 block text-[12px] text-red-700">{r.error}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </li>
  );
};

function MaintenanceMailHistory() {
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [followUp, setFollowUp] = useState(null); // { send, type }

  const load = useCallback((p) => maintenanceMailService.history(p)
    .then((result) => { setData(result); setFailed(false); })
    .catch(() => setFailed(true)), []);

  useEffect(() => { load(page); }, [load, page]);

  if (failed) {
    return (
      <p className="mt-6 text-[14px] text-red-700">
        Couldn't load the sent mails.{" "}
        <button type="button" onClick={() => load(page)} className="font-semibold underline">Try again</button>
      </p>
    );
  }
  if (!data) return <Loader2 size={20} className="mt-8 animate-spin text-[#a39fb8]" aria-label="Loading" />;
  if (!data.sends.length) return <p className="mt-6 text-[14px] text-[#6b6785]">No maintenance mails have been sent yet.</p>;

  const stats = data.stats || {};
  const tiles = [
    { label: "Maintenance mails sent", value: stats.sends ?? data.total, Icon: Mail },
    { label: "Customer mails delivered", value: stats.customersMailed, Icon: Users },
    { label: "Underway right now", value: stats.underway, Icon: Wrench },
    { label: "Can still get Cancel / Completed", value: stats.awaitingFollowUp, Icon: Clock },
  ];

  return (
    <div className="mt-6">
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((tile) => (
          <div key={tile.label} className="flex items-center gap-3 rounded-xl border border-[#e4def2] bg-white px-4 py-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#f1edfc] text-[#6c5ce7]"><tile.Icon size={17} /></span>
            <div className="flex min-w-0 flex-col-reverse">
              <dt className="text-[12px] leading-snug text-[#6b6785]">{tile.label}</dt>
              <dd className="text-[20px] font-semibold leading-tight text-[#1a1b21]">{tile.value ?? "–"}</dd>
            </div>
          </div>
        ))}
      </dl>
      <div className="mb-2 mt-6 hidden xl:grid grid-cols-[9.5rem_minmax(0,1.5fr)_minmax(0,1.2fr)_minmax(0,0.8fr)_1rem] gap-x-6 px-5 pr-[calc(1rem+15.25rem)] text-[12px] font-medium uppercase tracking-wide text-[#8a86a3]">
        <span>Sent</span><span>Maintenance</span><span>Window</span><span>Reached</span><span />
      </div>
      <ul className="mt-6 flex flex-col gap-2.5 xl:mt-0">
        {data.sends.map((send) => <Send key={send._id} send={send} onFollowUp={(s, type) => setFollowUp({ send: s, type })} />)}
      </ul>
      {followUp && (
        <MaintenanceFollowUp send={followUp.send} type={followUp.type}
          onClose={() => setFollowUp(null)} onSent={() => { setFollowUp(null); load(page); }} />
      )}
      {data.pages > 1 && (
        <div className="mt-4 flex items-center gap-3 text-[13px] text-[#6b6785]">
          <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}
            className={`rounded-lg border border-[#e4def2] bg-white px-3 py-1.5 font-medium disabled:opacity-40 ${focusRing}`}>Newer</button>
          <span>Page {data.page} of {data.pages}</span>
          <button type="button" disabled={page >= data.pages} onClick={() => setPage(page + 1)}
            className={`rounded-lg border border-[#e4def2] bg-white px-3 py-1.5 font-medium disabled:opacity-40 ${focusRing}`}>Older</button>
        </div>
      )}
    </div>
  );
}

export default MaintenanceMailHistory;
