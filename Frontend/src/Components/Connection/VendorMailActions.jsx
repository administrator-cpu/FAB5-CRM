import React, { useEffect, useState } from "react";
import { Mail, MailX } from "lucide-react";
import { handleRequest } from "../../Services/handleRequest";
import { vendorMailService } from "../../Services/vendorMailService";
import ConfirmDialog from "../Utils/ConfirmDialog";

const Recipients = ({ label, emails }) => (
  <>
    <dt className="text-slate-500">{label}</dt>
    <dd className="min-w-0 font-medium text-slate-800">
      {emails.length ? emails.map((email) => <p key={email} className="break-all">{email}</p>) : "None"}
    </dd>
  </>
);

// Who the mail goes to, as the server will send it.
const Preview = ({ connectionId, mailId }) => {
  const [plan, setPlan] = useState(null);

  useEffect(() => {
    let active = true;
    vendorMailService.preview(connectionId, mailId)
      .then((data) => { if (active) setPlan(data); })
      .catch(() => { if (active) setPlan({ status: "Unknown" }); });
    return () => { active = false; };
  }, [connectionId, mailId]);

  if (!plan) return <p className="mt-3 text-slate-500">Checking who will be emailed…</p>;
  if (plan.status !== "Ready") {
    return (
      <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-800">
        {plan.error ? `This mail can't be sent: ${plan.error}.` : "Couldn't check who will be emailed."}
      </p>
    );
  }
  return (
    <div className="mt-3 rounded-xl border border-slate-200 p-4">
      <p className="mb-2 flex items-center gap-2 font-semibold text-slate-800"><Mail size={16} /> Email will be sent to</p>
      <dl className="grid max-h-40 grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 overflow-y-auto">
        <Recipients label="To" emails={plan.to} />
        <Recipients label="CC" emails={plan.cc} />
      </dl>
    </div>
  );
};

// Send / Don't send for a vendor mail waiting on an admin.
const VendorMailActions = ({ connection, mail, onDone }) => {
  const [open, setOpen] = useState(null); // "send" | "decline"
  const [busy, setBusy] = useState(false);
  const type = mail.type.toLowerCase();

  const run = async (action) => {
    setBusy(true);
    await handleRequest(action);
    setBusy(false);
    setOpen(null);
    // Refresh after a failure too: it is shown as failed, or someone else may have handled it already.
    onDone();
  };

  const summary = (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-xl bg-slate-50 p-4">
      <dt className="text-slate-500">Customer</dt>
      <dd className="font-semibold text-slate-800">{connection.customer?.name || "Unknown"}</dd>
      <dt className="text-slate-500">Circuit</dt>
      <dd className="font-semibold text-slate-800">{connection.fabCircuitId || connection.opportunityId}</dd>
      <dt className="text-slate-500">LSI</dt>
      <dd className="font-semibold text-slate-800">{connection.telecoCircuitId || "Missing"}</dd>
      {mail.reasonCategory && (
        <>
          <dt className="text-slate-500">Reason</dt>
          <dd className="break-words text-slate-800">{mail.reasonCategory}</dd>
        </>
      )}
    </dl>
  );

  return (
    <div className="flex items-center gap-2 shrink-0">
      <button type="button" onClick={() => setOpen("decline")}
        className="bg-slate-50 text-slate-700 border border-slate-200 hover:bg-slate-100 px-3 py-1.5 rounded text-sm font-semibold">
        Don't send
      </button>
      <button type="button" onClick={() => setOpen("send")}
        className="bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded text-sm font-semibold shadow">
        {mail.status === "Failed" ? "Send again" : "Send mail"}
      </button>

      {open === "send" && (
        <ConfirmDialog icon={<Mail size={22} />} title={`Send the ${type} mail to Airtel?`} confirmLabel="Send mail" busyLabel="Sending…" busy={busy}
          onClose={() => setOpen(null)}
          onConfirm={() => run(() => vendorMailService.send(connection._id, mail._id))}>
          {summary}
          <Preview connectionId={connection._id} mailId={mail._id} />
        </ConfirmDialog>
      )}

      {open === "decline" && (
        <ConfirmDialog icon={<MailX size={22} />} tone="danger" title={`Don't send the ${type} mail?`} confirmLabel="Don't send" busyLabel="Saving…" busy={busy}
          onClose={() => setOpen(null)}
          onConfirm={() => run(() => vendorMailService.decline(connection._id, mail._id))}>
          {summary}
          <p className="mt-3">Airtel won't be emailed about this {type}. The connection itself stays as it is.</p>
        </ConfirmDialog>
      )}
    </div>
  );
};

export default VendorMailActions;
