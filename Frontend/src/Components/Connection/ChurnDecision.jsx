import React, { useEffect, useState } from "react";
import { Check, Mail, X } from "lucide-react";
import { handleRequest } from "../../Services/handleRequest";
import { churnRequestService } from "../../Services/churnRequestService";
import ConfirmDialog from "../Utils/ConfirmDialog";

const formatDate = (value) => new Date(value).toLocaleString("en-IN", { dateStyle: "medium" });

const effectOf = (request) => ({
  Termination: "The 30-day notice period starts today.",
  Extension: `The disconnection date moves to ${formatDate(request.newDate)}.`,
  Retention: "The disconnection is cancelled and the connection becomes active again.",
})[request.type];

const Recipients = ({ label, emails }) => (
  <>
    <dt className="text-slate-500">{label}</dt>
    <dd className="min-w-0 font-medium text-slate-800">
      {emails.length ? emails.map((email) => <p key={email} className="break-all">{email}</p>) : "None"}
    </dd>
  </>
);

// Who the vendor mail goes to if the request is approved, as the server will send it.
const VendorMailPreview = ({ connectionId, requestId }) => {
  const [mail, setMail] = useState(null);

  useEffect(() => {
    let active = true;
    churnRequestService.previewVendorMail(connectionId, requestId)
      .then((data) => { if (active) setMail(data); })
      .catch(() => { if (active) setMail({ status: "Unknown" }); });
    return () => { active = false; };
  }, [connectionId, requestId]);

  if (!mail) return <p className="mt-3 text-slate-500">Checking who will be emailed…</p>;
  if (mail.status === "Skipped") return <p className="mt-3">No vendor mail will be sent. {mail.error}.</p>;
  if (mail.status !== "Ready") {
    return (
      <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-800">
        {mail.status === "Failed"
          ? `The vendor mail can't be sent: ${mail.error}. You can still approve and send it later from the connection page.`
          : "Couldn't check who will be emailed."}
      </p>
    );
  }
  return (
    <div className="mt-3 rounded-xl border border-slate-200 p-4">
      <p className="mb-2 flex items-center gap-2 font-semibold text-slate-800"><Mail size={16} /> Email will be sent to</p>
      <dl className="grid max-h-40 grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 overflow-y-auto">
        <Recipients label="To" emails={mail.to} />
        <Recipients label="CC" emails={mail.cc} />
      </dl>
    </div>
  );
};

// Approve / Reject for a pending termination, extension or retention request (admins only).
const ChurnDecision = ({ connection, request, onDecided }) => {
  const [open, setOpen] = useState(null); // "approve" | "reject"
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const type = request.type.toLowerCase();

  const decide = async (action) => {
    setBusy(true);
    const result = await handleRequest(action);
    setBusy(false);
    setOpen(null);
    // Refresh after a refusal too: someone else may have decided it already.
    onDecided(Boolean(result));
  };

  const summary = (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-xl bg-slate-50 p-4">
      <dt className="text-slate-500">Customer</dt>
      <dd className="font-semibold text-slate-800">{connection.customer?.name || "Unknown"}</dd>
      <dt className="text-slate-500">Circuit</dt>
      <dd className="font-semibold text-slate-800">{connection.fabCircuitId || connection.opportunityId}</dd>
      <dt className="text-slate-500">LSI</dt>
      <dd className="font-semibold text-slate-800">{connection.telecoCircuitId || "Missing"}</dd>
      {request.reason && (
        <>
          <dt className="text-slate-500">Reason</dt>
          <dd className="break-words text-slate-800">{request.reason}</dd>
        </>
      )}
      <dt className="text-slate-500">Requested by</dt>
      <dd className="text-slate-800">{request.requestedBy?.name || "Unknown"}</dd>
    </dl>
  );

  return (
    <div className="flex items-center gap-2 shrink-0">
      <button type="button" onClick={() => setOpen("reject")}
        className="bg-red-50 text-red-700 border border-red-200 hover:bg-red-100 px-3 py-1.5 rounded text-sm font-semibold">
        Reject
      </button>
      <button type="button" onClick={() => setOpen("approve")}
        className="bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded text-sm font-semibold shadow">
        Approve
      </button>

      {open === "approve" && (
        <ConfirmDialog icon={<Check size={22} />} title={`Approve this ${type}?`} confirmLabel="Approve" busyLabel="Approving…" busy={busy}
          onClose={() => setOpen(null)}
          onConfirm={() => decide(() => churnRequestService.approve(connection._id, request._id))}>
          {summary}
          <p className="mt-3">{effectOf(request)}</p>
          <VendorMailPreview connectionId={connection._id} requestId={request._id} />
        </ConfirmDialog>
      )}

      {open === "reject" && (
        <ConfirmDialog icon={<X size={22} />} tone="danger" title={`Reject this ${type}?`} confirmLabel="Reject" busyLabel="Rejecting…" busy={busy}
          disabled={!reason.trim()} onClose={() => setOpen(null)}
          onConfirm={() => decide(() => churnRequestService.reject(connection._id, request._id, reason.trim()))}>
          {summary}
          <label className="mt-3 block font-semibold text-slate-700">
            Reason for rejecting
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} required autoFocus
              className="mt-1 w-full resize-none rounded-xl border border-slate-300 p-3 font-normal focus:border-rose-400 focus:outline-none" />
          </label>
        </ConfirmDialog>
      )}
    </div>
  );
};

export default ChurnDecision;
