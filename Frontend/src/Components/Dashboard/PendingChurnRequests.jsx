import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../Context/AuthContext";
import { useDashboard } from "../../Context/DashboardContext";
import { churnRequestService } from "../../Services/churnRequestService";
import ChurnDecision from "../Connection/ChurnDecision";

const formatDate = (value) => new Date(value).toLocaleString("en-IN", { dateStyle: "medium" });

// Admin dashboard: termination, extension and retention requests waiting for a decision.
function PendingChurnRequests() {
  const { getDashboardData } = useAuth();
  // metrics is refetched whenever any connection changes, so it doubles as the signal to reload.
  const { metrics } = useDashboard();
  const [requests, setRequests] = useState([]);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => churnRequestService.listPending()
    .then((data) => { setRequests(data.requests || []); setFailed(false); })
    .catch(() => setFailed(true)), []);

  useEffect(() => { load(); }, [load, metrics]);

  const handleDecided = (changed) => {
    load();
    if (changed) getDashboardData();
  };

  if (failed) {
    return (
      <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
        Couldn't load the requests waiting for approval.{" "}
        <button type="button" onClick={load} className="font-semibold underline">Try again</button>
      </p>
    );
  }
  if (!requests.length) return null;

  return (
    <section className="bg-white rounded-2xl border border-amber-200 p-5">
      <h2 className="text-base font-semibold text-gray-900">
        Waiting for your approval <span className="text-amber-700">({requests.length})</span>
      </h2>
      <ul className="mt-2 divide-y divide-gray-100 max-h-80 overflow-y-auto">
        {requests.map((request) => {
          const { connection } = request;
          return (
            <li key={request._id} className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="text-sm min-w-0">
                <p className="font-semibold text-gray-800">
                  {request.type} · {connection.customer?.name || "Unknown customer"}{" "}
                  <Link to={`/customer/${connection.customer?._id}/connection/${connection._id}/history`} className="text-indigo-600 hover:underline font-medium">
                    {connection.fabCircuitId || connection.opportunityId}
                  </Link>
                </p>
                <p className="text-xs text-gray-500">
                  {connection.technicalDetails?.telcoProvider || "No provider"} LSI {connection.telecoCircuitId || "missing"} · by {request.requestedBy?.name || "Unknown"} on {formatDate(request.requestedAt)}
                  {request.type !== "Termination" && connection.terminationDetails?.finalDate && ` · disconnects on ${formatDate(connection.terminationDetails.finalDate)}`}
                </p>
                {request.reason && <p className="text-xs text-gray-700 mt-0.5">Reason: {request.reason}</p>}
                {request.newDate && <p className="text-xs text-gray-700 mt-0.5">Extend to {formatDate(request.newDate)}</p>}
              </div>
              <ChurnDecision connection={connection} request={request} onDecided={handleDecided} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default PendingChurnRequests;
