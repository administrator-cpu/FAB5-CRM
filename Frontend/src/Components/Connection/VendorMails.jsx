import React from "react";
import VendorMailActions from "./VendorMailActions";

// Airtel mails of one connection, newest first: what they were about and whether an admin sent them.

const formatDate = (value) => (value ? new Date(value).toLocaleString("en-IN", { dateStyle: "medium" }) : "N/A");

const STATUS = {
  Pending: ["Waiting for admin", "text-amber-700 bg-amber-50 border-amber-200"],
  Sending: ["Sending", "text-amber-700 bg-amber-50 border-amber-200"],
  Sent: ["Sent", "text-emerald-700 bg-emerald-50 border-emerald-200"],
  Failed: ["Failed", "text-red-700 bg-red-50 border-red-200"],
  Declined: ["Not sent", "text-gray-600 bg-gray-50 border-gray-200"],
};

const VendorMails = ({ connection, isAdmin, onChanged }) => {
  const mails = [...(connection.vendorMails || [])].reverse();
  if (!mails.length) return null;

  return (
    <div className="mb-6 bg-white p-5 rounded-xl shadow-sm border border-gray-100">
      <h2 className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-3 border-b pb-2">Vendor (Airtel) Mails</h2>
      <ul className="divide-y divide-gray-100">
        {mails.map((mail) => {
          const [label, style] = STATUS[mail.status];
          return (
            <li key={mail._id} className="py-3 flex flex-wrap items-start justify-between gap-3">
              <div className="flex flex-col gap-1 text-sm">
                <p className="font-semibold text-gray-800">
                  {mail.type} request
                  <span className={`ml-2 px-2 py-0.5 rounded-full border text-[11px] font-bold ${style}`}>{label}</span>
                </p>
                {mail.reasonCategory && <p className="text-gray-600">Reason: {mail.reasonCategory}</p>}
                <p className="text-xs text-gray-500">
                  {mail.type} by {mail.raisedBy?.name || "Unknown"} on {formatDate(mail.raisedAt)}
                  {mail.status === "Sent" && ` · sent by ${mail.decidedBy?.name || "Unknown"} on ${formatDate(mail.sentAt)}`}
                  {mail.status === "Declined" && ` · ${mail.decidedBy?.name || "Unknown"} chose not to send it on ${formatDate(mail.decidedAt)}`}
                </p>
                {mail.status === "Failed" && <p className="text-xs text-red-700">{mail.error}</p>}
              </div>
              {isAdmin && ["Pending", "Failed"].includes(mail.status) && (
                <VendorMailActions connection={connection} mail={mail} onDone={onChanged} />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default VendorMails;
