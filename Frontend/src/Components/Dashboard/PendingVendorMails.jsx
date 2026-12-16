import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useDashboard } from "../../Context/DashboardContext";
import { vendorMailService } from "../../Services/vendorMailService";
import VendorMailActions from "../Connection/VendorMailActions";

const formatDate = (value) => new Date(value).toLocaleString("en-IN", { dateStyle: "medium" });

// Admin dashboard: Airtel mails for terminations, extensions and retentions, waiting to be sent or declined.
function PendingVendorMails() {
  // metrics is refetched whenever any connection changes, so it doubles as the signal to reload.
  const { metrics } = useDashboard();
  const [mails, setMails] = useState([]);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => vendorMailService.listPending()
    .then((data) => { setMails(data.mails || []); setFailed(false); })
    .catch(() => setFailed(true)), []);

  useEffect(() => { load(); }, [load, metrics]);

  if (failed) {
    return (
      <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
        Couldn't load the vendor mails waiting for approval.{" "}
        <button type="button" onClick={load} className="font-semibold underline">Try again</button>
      </p>
    );
  }
  if (!mails.length) return null;

  return (
    <section className="bg-white rounded-2xl border border-amber-200 p-5">
      <h2 className="text-base font-semibold text-gray-900">
        Vendor mails waiting for approval <span className="text-amber-700">({mails.length})</span>
      </h2>
      <ul className="mt-2 divide-y divide-gray-100 max-h-80 overflow-y-auto">
        {mails.map((mail) => {
          const { connection } = mail;
          return (
            <li key={mail._id} className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="text-sm min-w-0">
                <p className="font-semibold text-gray-800">
                  {mail.type} · {connection.customer?.name || "Unknown customer"}{" "}
                  <Link to={`/customer/${connection.customer?._id}/connection/${connection._id}/history`} className="text-indigo-600 hover:underline font-medium">
                    {connection.fabCircuitId || connection.opportunityId}
                  </Link>
                </p>
                <p className="text-xs text-gray-500">
                  LSI {connection.telecoCircuitId || "missing"} · by {mail.raisedBy?.name || "Unknown"} on {formatDate(mail.raisedAt)} · now {connection.status}
                </p>
                {mail.reasonCategory && <p className="text-xs text-gray-700 mt-0.5">Reason: {mail.reasonCategory}</p>}
                {mail.status === "Failed" && <p className="text-xs text-red-700 mt-0.5">Last try failed: {mail.error}</p>}
              </div>
              <VendorMailActions connection={connection} mail={mail} onDone={load} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default PendingVendorMails;
