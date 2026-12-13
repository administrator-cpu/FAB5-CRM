import React, { useState } from "react";
import { handleRequest } from "../../Services/handleRequest";
import { churnRequestService } from "../../Services/churnRequestService";
import ChurnDecision from "./ChurnDecision";

// Termination, extension and retention requests of one connection, newest first: what was asked, what the
// admin decided and whether the vendor was emailed.

const formatDate = (value) => (value ? new Date(value).toLocaleString("en-IN", { dateStyle: "medium" }) : "N/A");

const STATUS_STYLES = {
  Pending: "text-amber-700 bg-amber-50 border-amber-200",
  Approved: "text-emerald-700 bg-emerald-50 border-emerald-200",
  Rejected: "text-red-700 bg-red-50 border-red-200",
  Expired: "text-gray-600 bg-gray-50 border-gray-200",
};

const VendorMail = ({ connectionId, request, isAdmin, onChanged }) => {
  const [sending, setSending] = useState(false);
  const mail = request.vendorMail;
  if (!mail?.status) return null;

  const resend = async () => {
    setSending(true);
    await handleRequest(() => churnRequestService.resendVendorMail(connectionId, request._id));
    setSending(false);
    onChanged();
  };

  if (mail.status === "Sent") return <p className="text-xs text-emerald-700">Vendor emailed on {formatDate(mail.sentAt)}</p>;
  if (mail.status === "Skipped") return <p className="text-xs text-gray-500">Vendor not emailed: {mail.error}</p>;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-red-700">
      <span>{mail.status === "Sending" ? "Vendor mail not confirmed yet" : `Vendor mail failed: ${mail.error}`}</span>
      {isAdmin && (
        <button type="button" onClick={resend} disabled={sending} className="font-semibold underline disabled:opacity-50">
          {sending ? "Sending…" : "Send again"}
        </button>
      )}
    </div>
  );
};

const ChurnRequests = ({ connection, isAdmin, onChanged }) => {
  const requests = [...(connection.churnRequests || [])].reverse();
  if (!requests.length) return null;

  return (
    <div className="mb-6 bg-white p-5 rounded-xl shadow-sm border border-gray-100">
      <h2 className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-3 border-b pb-2">Termination / Extension / Retention Requests</h2>
      <ul className="divide-y divide-gray-100">
        {requests.map((request) => (
          <li key={request._id} className="py-3 flex flex-wrap items-start justify-between gap-3">
            <div className="flex flex-col gap-1 text-sm">
              <p className="font-semibold text-gray-800">
                {request.type}
                <span className={`ml-2 px-2 py-0.5 rounded-full border text-[11px] font-bold ${STATUS_STYLES[request.status]}`}>
                  {request.status === "Pending" ? "Waiting for admin approval" : request.status}
                </span>
              </p>
              {request.reason && <p className="text-gray-600">Reason: {request.reason}</p>}
              {request.newDate && <p className="text-gray-600">Extend to: {formatDate(request.newDate)}</p>}
              <p className="text-xs text-gray-500">
                Requested by {request.requestedBy?.name || "Unknown"} on {formatDate(request.requestedAt)}
                {request.decidedBy && ` · ${request.status} by ${request.decidedBy.name || "Unknown"} on ${formatDate(request.decidedAt)}`}
              </p>
              {request.rejectionReason && <p className="text-xs text-red-700">Rejected because: {request.rejectionReason}</p>}
              {request.status === "Expired" && <p className="text-xs text-gray-500">The notice period ended before it was decided.</p>}
              <VendorMail connectionId={connection._id} request={request} isAdmin={isAdmin} onChanged={onChanged} />
            </div>
            {isAdmin && request.status === "Pending" && (
              <ChurnDecision connection={connection} request={request} onDecided={onChanged} />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
};

export default ChurnRequests;
