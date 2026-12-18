import React, { useCallback, useEffect, useState } from "react";
import { Ban, CheckCheck, CheckCircle2, ChevronDown, Loader2, XCircle } from "lucide-react";
import { maintenanceMailService } from "../../Services/maintenanceMailService";
import MaintenanceFollowUp from "./MaintenanceFollowUp";

// Maintenance mails sent so far, newest first. Each send opens to show the customers it went to.

const formatDateTime = (value) => new Date(value).toLocaleString("en-IN", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true,
});
const formatWindow = (start, end) => (start && end ? `${formatDateTime(start)} to ${formatDateTime(end)}` : null);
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

  return (
    <li className="rounded-xl border border-[#e4def2] bg-white">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pr-4">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        className={`flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-1 rounded-xl px-5 py-3.5 text-left hover:bg-[#fbfaff] ${focusRing}`}>
        <span className="w-44 shrink-0 text-[13px] text-[#6b6785]">{formatDateTime(send.sentAt)}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-semibold text-[#1a1b21]">
            {send.changeId && <span className="mr-2 font-mono text-[#6c5ce7]">{send.changeId}</span>}
            {send.subject}
          </span>
          <span className="block text-[12px] text-[#8a86a3]">Sent by {send.sentBy}</span>
        </span>
        <span className="text-[13px] text-[#4b4863]">
          {sent > 0 && `${plural(sent, "customer")} mailed`}
          {failed > 0 && <span className={`${sent ? "ml-2 " : ""}font-medium text-red-700`}>{failed} failed</span>}
        </span>
        <ChevronDown size={16} className={`text-[#8a86a3] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      <span className="pl-5 sm:pl-0"><FollowUpActions send={send} onChoose={(type) => onFollowUp(send, type)} /></span>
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

  return (
    <div className="mt-6 max-w-5xl">
      <ul className="flex flex-col gap-2.5">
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
