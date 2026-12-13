import React, { useState } from "react";
import { useCustomer } from "../../Context/CustomerContext";
import { useAuth } from "../../Context/AuthContext";
import { useNavigate, useParams } from "react-router-dom";
import toast from "react-hot-toast";
import { PowerOff, CalendarClock, AlertTriangle } from "lucide-react";

// FIX APPLIED HERE: Moved the pure function completely outside the component
const formatDate = (date) => {
  return date.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
};

// Keep in step with Backend/src/constants/disconnectionReasons.js.
const DISCONNECTION_REASONS = [
  "Service issue",
  "Better commercial from competition",
  "Customer closed its business",
  "Inter state shifting not allowed",
  "Miscellaneous",
];
// Details are optional, except for "Miscellaneous" where they are the reason.
const DETAILS_REQUIRED = ["Miscellaneous"];

function Disconnect() {
  const { disconnection } = useCustomer();
  const { user } = useAuth();
  const needsApproval = user?.role !== "admin";
  const navigate = useNavigate();
  const { cid, id } = useParams();

  const [reasonCategory, setReasonCategory] = useState("");
  const [details, setDetails] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const detailsRequired = DETAILS_REQUIRED.includes(reasonCategory);
  const canSubmit = Boolean(reasonCategory) && (!detailsRequired || details.trim());

  const handleSubmit = async (e) => {
    e.preventDefault();
    
    if (!reasonCategory) {
      toast.error("Please choose the reason for disconnection.");
      return;
    }
    if (detailsRequired && !details.trim()) {
      toast.error("Please describe the reason for disconnection.");
      return;
    }

    if (isSubmitting) return;
    setIsSubmitting(true);

    const result = await disconnection(cid, { reasonCategory, details: details.trim() });
    setIsSubmitting(false);
    if (result) navigate(`/customer/${id}`);
  };

  const today = new Date();
  const lastDate = new Date(today);
  lastDate.setDate(today.getDate() + 30);

  return (
    <section className="bg-slate-50/50 rounded-2xl p-6 border border-slate-200 shadow-sm ">
      
      <div className="mb-8 border-b border-slate-200 pb-4">
        <h2 className="text-2xl font-bold text-slate-800 flex items-center gap-3">
          <div className="p-2 bg-rose-100 text-rose-600 rounded-lg">
            <PowerOff size={20} />
          </div>
          Initiate Disconnection
        </h2>
        <p className="text-slate-500 text-sm mt-2">
          Submit a request to terminate this connection. A standard 30-day notice period applies.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="flex flex-col gap-8 ">
        
        <div className="bg-amber-50 border-l-4 border-amber-500 p-4 rounded-r-xl flex gap-3 shadow-sm">
          <AlertTriangle className="text-amber-600 shrink-0 mt-0.5" size={20} />
          <div>
            <h4 className="text-amber-800 font-bold text-sm">{needsApproval ? "Needs Admin Approval" : "Notice Period Initiated"}</h4>
            <p className="text-amber-700 text-xs mt-1 leading-relaxed">
              {needsApproval ? "The 30-day notice period starts when an admin approves this request" : "Once submitted, the 30-day notice period starts"}. Billing continues until the final disconnection date. The customer must clear all pending dues before final termination.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm flex items-start gap-4">
            <div className="p-3 bg-slate-100 text-slate-600 rounded-lg">
              <CalendarClock size={24} />
            </div>
            <div>
              <p className="text-xs font-bold text-slate-400 uppercase tracking-wider">Request Raised On</p>
              <p className="text-xl font-extrabold text-slate-800 mt-1">{formatDate(today)}</p>
              <p className="text-xs text-slate-500 mt-1 font-medium">Today</p>
            </div>
          </div>

          <div className="bg-white border border-rose-200 rounded-xl p-5 shadow-sm flex items-start gap-4 relative overflow-hidden">
            <div className="absolute top-0 right-0 w-24 h-24 bg-rose-50 rounded-bl-full -z-10"></div>
            <div className="p-3 bg-rose-100 text-rose-600 rounded-lg z-10">
              <PowerOff size={24} />
            </div>
            <div className="z-10">
              <p className="text-xs font-bold text-rose-500 uppercase tracking-wider">Final Disconnection</p>
              <p className="text-xl font-extrabold text-rose-700 mt-1">{formatDate(lastDate)}</p>
              <p className="text-xs text-rose-500 mt-1 font-medium">{needsApproval ? "If approved today" : "30 days from today"}</p>
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <label htmlFor="reasonCategory" className="text-sm font-semibold text-slate-700">
            Reason for Disconnection <span className="text-red-500">*</span>
          </label>
          <select
            name="reasonCategory"
            id="reasonCategory"
            required
            value={reasonCategory}
            onChange={(e) => setReasonCategory(e.target.value)}
            className={`w-full bg-white border border-slate-300 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all shadow-sm ${reasonCategory ? "text-slate-700" : "text-slate-400"}`}
          >
            <option value="" disabled>Select a reason</option>
            {DISCONNECTION_REASONS.map((option) => (
              <option key={option} value={option} className="text-slate-700">{option}</option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-2">
          <label htmlFor="details" className="text-sm font-semibold text-slate-700">
            Details {detailsRequired ? <span className="text-red-500">*</span> : <span className="font-normal text-slate-400">(optional)</span>}
          </label>
          <textarea
            name="details"
            id="details"
            required={detailsRequired}
            maxLength={1000}
            placeholder={detailsRequired ? "Describe why the customer is disconnecting this service..." : "Anything else to note about this disconnection..."}
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            rows={3}
            className="w-full bg-white border border-slate-300 rounded-xl p-4 text-slate-700 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all resize-none shadow-sm"
          ></textarea>
        </div>

        <div className="pt-4 border-t border-slate-200">
          <button
            type="submit"
            disabled={isSubmitting || !canSubmit}
            className={`w-full md:w-auto px-8 py-3.5 rounded-xl font-bold text-white shadow-md transition-all active:scale-[0.98] flex items-center justify-center gap-2 ${
              isSubmitting || !canSubmit
                ? "bg-slate-300 cursor-not-allowed shadow-none text-slate-500"
                : "bg-rose-600 hover:bg-rose-700 hover:shadow-lg"
            }`}
          >
            {isSubmitting ? "Processing Request..." : needsApproval ? "Send for Admin Approval" : "Confirm & Raise Disconnection"}
          </button>
        </div>

      </form>
    </section>
  );
}

export default Disconnect;