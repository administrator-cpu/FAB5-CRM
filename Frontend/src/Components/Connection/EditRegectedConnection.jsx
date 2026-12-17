import React, { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import toast from "react-hot-toast";
import { AlertTriangle, CreditCard, MapPin, MessageSquare, Network } from "lucide-react";
import { useConnection } from "../../Context/ConnectionContext";
import { useCustomer } from "../../Context/CustomerContext";

const SERVICE_TYPES = ["DNC", "Mix", "ILL", "Peering", "IP"];
const TELCO_PROVIDERS = ["Airtel", "TCL", "Vodafone", "Jio", "Other"];

const inputClass =
  "w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-slate-700 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 outline-none transition-all";

const rupees = (value) => `₹ ${Number(value || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const formatDate = (value) =>
  value ? new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "";
// Keeps a saved 0 as "0", so it shows in the form instead of an empty box.
const asText = (value) => (value === undefined || value === null ? "" : String(value));

const fromConnection = (connection) => {
  const aEnd = connection.technicalDetails?.aEnd || {};
  const bEnd = connection.technicalDetails?.bEnd || {};
  const ipCount = Number(connection.ips?.count) || 0;
  const perIp = Number(connection.ips?.perIpCost) || (ipCount > 0 ? Number(connection.ips?.cost || 0) / ipCount : 0);
  return {
    serviceType: connection.serviceType || "",
    telcoProvider: connection.technicalDetails?.telcoProvider || "",
    AbtsId: aEnd.btsId || "", Aaddress: aEnd.address || "", Alatitude: asText(aEnd.latitude), Alongitude: asText(aEnd.longitude),
    BbtsId: bEnd.btsId || "", Baddress: bEnd.address || "", Blatitude: asText(bEnd.latitude), Blongitude: asText(bEnd.longitude),
    bandwidth: asText(connection.bandwidth),
    ratePerMb: asText(connection.commercials?.ratePerMb),
    ipCount: ipCount ? String(ipCount) : "",
    RatePerIP: perIp ? String(Math.round(perIp * 100) / 100) : "",
    otc: asText(connection.commercials?.otc ?? 0),
    advance: asText(connection.commercials?.advance ?? 0),
    remarks: connection.remarks || "",
  };
};

const Field = ({ label, required, hint, children, className = "" }) => (
  <label className={`flex flex-col gap-1.5 ${className}`}>
    <span className="text-sm font-semibold text-slate-700">
      {label}
      {required && <span className="text-red-500"> *</span>}
      {hint && <span className="text-slate-400 font-normal"> {hint}</span>}
    </span>
    {children}
  </label>
);

const TONES = {
  indigo: "bg-indigo-100 text-indigo-600",
  emerald: "bg-emerald-100 text-emerald-600",
  amber: "bg-amber-100 text-amber-600",
  slate: "bg-slate-200 text-slate-600",
};

const Section = ({ icon, tone, title, children }) => (
  <div className="bg-white rounded-2xl shadow-sm border border-slate-200/60 overflow-hidden">
    <div className="border-b border-slate-100 bg-slate-50/60 p-5 flex items-center gap-3">
      <div className={`p-2 rounded-lg ${TONES[tone]}`}>{icon}</div>
      <h3 className="text-lg font-bold text-slate-800">{title}</h3>
    </div>
    <div className="p-6 md:p-8 flex flex-col gap-6">{children}</div>
  </div>
);

const Computed = ({ label, value }) => (
  <div className="flex flex-col gap-1.5">
    <span className="text-sm font-semibold text-slate-700">{label}</span>
    <div className="w-full bg-indigo-50 border border-indigo-200 text-indigo-700 font-bold rounded-xl px-4 py-2.5 flex items-center justify-between">
      <span>{value}</span>
      <span className="text-[10px] bg-indigo-200 text-indigo-800 px-2 py-0.5 rounded-full">Auto</span>
    </div>
  </div>
);

// Edit a rejected new order (or a new order still waiting for its signed documents) and send it back for approval.
function EditRegectedConnection() {
  const { id, cid } = useParams();
  const navigate = useNavigate();
  const { getConnectionById, singleConnectionData, updateConnection } = useConnection();
  const { customerInformation, getCustomerById } = useCustomer();

  // What the user has typed; until then the form shows the saved order. A later refresh of the
  // connection never wipes what is being typed.
  const [edits, setData] = useState(null);
  const [chosenBillingId, setBillingProfileId] = useState(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    getConnectionById(cid);
  }, [cid, getConnectionById]);

  useEffect(() => {
    if (customerInformation?._id !== id) getCustomerById(id);
  }, [id, customerInformation?._id, getCustomerById]);

  const connection = singleConnectionData?._id === cid ? singleConnectionData : null;

  if (!connection) {
    return <section className="max-w-5xl mx-auto w-full py-16 px-4 text-center text-slate-500">Loading connection…</section>;
  }

  const backTo = `/customer/${id}/connection/${cid}/history`;
  const history = connection.history || [];
  const wasLive = history.some((h) => h.action === "ACTIVATED");

  if (wasLive || !["Rejected", "Pending"].includes(connection.status)) {
    return (
      <section className="max-w-3xl mx-auto w-full py-12 px-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-8 flex flex-col gap-4">
          <h2 className="text-xl font-semibold text-slate-900">This connection can't be edited here</h2>
          <p className="text-slate-600 text-sm">
            {wasLive
              ? "It has been live. A rejected change to a live link is dropped and the link keeps running as before. Raise a new MACD request for the change."
              : `Only rejected orders, or new orders still waiting for signed documents, can be edited. This one is ${connection.status}.`}
          </p>
          <Link to={backTo} className="self-start bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 rounded-lg text-sm font-semibold">
            Back to the connection
          </Link>
        </div>
      </section>
    );
  }

  const lastRejection = [...history].reverse().find((h) => h.action === "REJECTED");
  const rejection = connection.status === "Rejected" && connection.rejectionDetails?.reason
    ? {
        reason: connection.rejectionDetails.reason,
        by: connection.rejectionDetails.rejectedBy?.name || lastRejection?.performedBy?.name,
        at: connection.rejectionDetails.rejectedAt,
      }
    : null;

  const data = edits || fromConnection(connection);
  const billingProfileId = chosenBillingId ?? (connection.billingProfileId ? String(connection.billingProfileId) : "");
  const billingProfiles = customerInformation?._id === id ? customerInformation.billingProfile || [] : [];
  const selectedBillingId = billingProfiles.length === 1 ? billingProfiles[0]._id : billingProfileId;

  const isIpOnly = data.serviceType === "IP";
  const hasBEnd = !isIpOnly && data.serviceType !== "ILL";
  const ipTotal = Number(data.ipCount || 0) * Number(data.RatePerIP || 0);
  const newMrc = (isIpOnly ? 0 : Number(data.bandwidth || 0) * Number(data.ratePerMb || 0)) + ipTotal;
  const oldMrc = Number(connection.commercials?.mrc || 0);
  const mrcChanged = Math.round(newMrc * 100) !== Math.round(oldMrc * 100);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setData((prev) => ({ ...(prev || fromConnection(connection)), [name]: value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSaving) return;
    if (billingProfiles.length > 1 && !selectedBillingId) return toast.error("Choose a billing address");
    if (isIpOnly && Number(data.ipCount || 0) < 1) return toast.error("An IP order needs at least 1 IP");

    setIsSaving(true);
    const payload = {
      ...data,
      ...(isIpOnly ? { bandwidth: "0", ratePerMb: "0" } : {}),
      ...(hasBEnd ? {} : { BbtsId: "", Baddress: "", Blatitude: "", Blongitude: "" }),
      ...(selectedBillingId ? { billingProfileId: selectedBillingId } : {}),
    };
    const result = await updateConnection(cid, payload);
    setIsSaving(false);
    // On failure the error shows as a toast and the form stays, so nothing typed is lost.
    if (result) navigate(backTo);
  };

  const renderEnd = (side, title, required) => (
    <div className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-slate-50/40 p-5">
      <h4 className="font-semibold text-slate-800">{title}</h4>
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Field label="BTS ID">
          <input name={`${side}btsId`} value={data[`${side}btsId`]} onChange={handleChange} className={inputClass} placeholder="e.g. BTS-101" />
        </Field>
        <Field label="Address" required={required} className="md:col-span-3">
          <textarea
            name={`${side}address`} value={data[`${side}address`]} onChange={handleChange} rows={2} required={required}
            className={`${inputClass} resize-none`} placeholder="Street, city, state - pincode"
          />
        </Field>
        <Field label="Latitude" hint="(optional)">
          <input name={`${side}latitude`} value={data[`${side}latitude`]} onChange={handleChange} className={inputClass} placeholder="e.g. 28.7041" />
        </Field>
        <Field label="Longitude" hint="(optional)">
          <input name={`${side}longitude`} value={data[`${side}longitude`]} onChange={handleChange} className={inputClass} placeholder="e.g. 77.1025" />
        </Field>
      </div>
    </div>
  );

  return (
    <section className="flex flex-col min-h-screen">
      <div className="max-w-6xl mx-auto w-full py-8 px-4 md:px-8">
        <div className="mb-6">
          <h2 className="text-3xl md:text-4xl font-semibold text-slate-900 tracking-tight">
            {connection.status === "Rejected" ? "Edit and resubmit" : "Edit order"} {connection.opportunityId}
          </h2>
          <p className="text-slate-500 mt-2">
            {connection.status === "Rejected"
              ? "Fix what the approver asked for. Saving sends the order back for approval."
              : "Change the order before the customer signs the CAF and PO."}
          </p>
        </div>

        {rejection && (
          <div className="mb-8 flex gap-3 rounded-2xl border border-red-200 bg-red-50 p-5">
            <AlertTriangle className="text-red-600 shrink-0 mt-0.5" size={20} />
            <div>
              <h3 className="font-bold text-red-800">Rejected: what to fix</h3>
              <p className="text-red-700 mt-1 whitespace-pre-line">{rejection.reason}</p>
              <p className="text-red-500 text-xs mt-2">
                {[rejection.by && `By ${rejection.by}`, rejection.at && `on ${formatDate(rejection.at)}`].filter(Boolean).join(" ")}
              </p>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-8">
          <Section icon={<Network size={20} />} tone="indigo" title="Service">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <Field label="Service type" required>
                <select name="serviceType" value={data.serviceType} onChange={handleChange} className={inputClass} required>
                  <option value="" disabled>Select service type...</option>
                  {SERVICE_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                </select>
              </Field>
              <Field label="Telecom provider" required>
                <select name="telcoProvider" value={data.telcoProvider} onChange={handleChange} className={inputClass} required>
                  <option value="" disabled>Select provider...</option>
                  {TELCO_PROVIDERS.map((provider) => <option key={provider} value={provider}>{provider}</option>)}
                </select>
              </Field>
            </div>
          </Section>

          <Section icon={<MapPin size={20} />} tone="emerald" title="Locations">
            {renderEnd("A", "A end", !isIpOnly)}
            {hasBEnd && renderEnd("B", "B end", true)}
          </Section>

          <Section icon={<CreditCard size={20} />} tone="amber" title="Commercials and billing">
            <Field label="Billing address" required={billingProfiles.length > 1} hint="(printed on the CAF and PO)">
              {billingProfiles.length === 0 ? (
                <p className="text-sm text-slate-500 bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5">
                  No billing address saved for this customer. N/A will be printed.
                </p>
              ) : (
                <select
                  value={selectedBillingId} onChange={(e) => setBillingProfileId(e.target.value)} disabled={billingProfiles.length === 1}
                  className={`${inputClass} disabled:opacity-80`} required={billingProfiles.length > 1}
                >
                  <option value="" disabled>Select billing address...</option>
                  {billingProfiles.map((profile, i) => (
                    <option key={profile._id} value={profile._id}>
                      {[profile.label || `Billing ${i + 1}`, profile.gstNumber || "No GST", [profile.address?.city, profile.address?.state].filter(Boolean).join(", ")].filter(Boolean).join(" — ")}
                    </option>
                  ))}
                </select>
              )}
            </Field>

            {!isIpOnly && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-6 border-t border-slate-100">
                <Field label="Bandwidth (Mbps)" required>
                  <input type="number" min="1" step="any" name="bandwidth" value={data.bandwidth} onChange={handleChange} className={inputClass} required />
                </Field>
                <Field label="Rate per Mb (₹)" required>
                  <input type="number" min="0" step="any" name="ratePerMb" value={data.ratePerMb} onChange={handleChange} className={inputClass} required />
                </Field>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-6 border-t border-slate-100">
              <Field label="Number of IPs" required={isIpOnly}>
                <input type="number" min={isIpOnly ? 1 : 0} step="1" name="ipCount" value={data.ipCount} onChange={handleChange} className={inputClass} required={isIpOnly} placeholder="0" />
              </Field>
              <Field label="Per IP cost (₹)">
                <input type="number" min="0" step="any" name="RatePerIP" value={data.RatePerIP} onChange={handleChange} className={inputClass} placeholder="0" />
              </Field>
              <Computed label="Total IP cost" value={rupees(ipTotal)} />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-6 border-t border-slate-100">
              <Field label="One time charge (₹)">
                <input type="number" min="0" step="any" name="otc" value={data.otc} onChange={handleChange} className={inputClass} placeholder="0" />
              </Field>
              <Field label="Advance payment (₹)">
                <input type="number" min="0" step="any" name="advance" value={data.advance} onChange={handleChange} className={inputClass} placeholder="0" />
              </Field>
              <div className="flex flex-col gap-1">
                <Computed label="MRC" value={rupees(newMrc)} />
                {mrcChanged && <span className="text-xs text-slate-500">Was {rupees(oldMrc)}</span>}
              </div>
            </div>
          </Section>

          <Section icon={<MessageSquare size={20} />} tone="slate" title="Remarks">
            <textarea
              name="remarks" value={data.remarks} onChange={handleChange} rows={3}
              placeholder="Note what you changed for the approver"
              className={`${inputClass} p-4 resize-none`}
            />
          </Section>

          {connection.status === "Rejected" && (
            <p className="text-sm text-blue-800 bg-blue-50 border border-blue-100 rounded-xl px-4 py-3">
              Saving sends the order back to Pending for approval and emails the person who rejected it. If anything printed
              on the CAF or PO changes, new copies are generated and the customer needs to sign them again.
            </p>
          )}

          <div className="flex flex-col-reverse md:flex-row gap-3 md:justify-end mb-[10vh]">
            <Link to={backTo} className="text-center px-6 py-3 rounded-xl font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50">
              Cancel
            </Link>
            <button
              type="submit" disabled={isSaving}
              className="px-6 py-3 rounded-xl font-bold text-white bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 disabled:cursor-not-allowed shadow-md"
            >
              {isSaving ? "Saving..." : connection.status === "Rejected" ? "Save and resubmit" : "Save changes"}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}

export default EditRegectedConnection;
