import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Lock, Plus, Trash2, Paperclip, Save } from "lucide-react";
import toast from "react-hot-toast";
import { useAuth } from "../../Context/AuthContext";
import { handleRequest } from "../../Services/handleRequest";
import { ipJustificationService } from "../../Services/ipJustificationService";

// Customer IP Address Justification Form, laid out like the printed PDF and filled in on the page.
// Questions 1–4 come from the CRM (shown locked); question 5 (email) starts as the CRM email and can be
// changed; the user fills in 6–12, the utilization table and an optional network diagram. Saving
// generates the PDF and returns to the customer page.

const INTRO = [
  [{ text: "Fab Five Network Pvt. Ltd. ", bold: true }, { text: "provides Wireless and Wire line & Optical Fiber Internet connectivity to its customers. Any customer using the Fab Five Network Pvt. Ltd. for accessing the Internet are allocated IP addresses in the public IP address space allocated to Fab Five Network Pvt. Ltd. by APNIC (Asia Pacific Network information Centre) and IRINN ( Indian Registry for Internet Names and Numbers ). IRINN and APNIC is the organization responsible for managing and authorizing allocation of IP addresses in the Asia Pacific region including India." }],
  [{ text: "All the IP addresses allocated by Fab Five Network Pvt. Ltd. to its customers have to be justified to APNIC and IRINN. By default Fab Five Network Pvt. Ltd. allocates a /30 IP address block (4 IP addresses), which will support typical requirements for most customers (e.g. DNS server, Mail server, Web server, and 100 workstations)." }],
  [{ text: "Fab Five Network Pvt. Ltd. is required to justify IP address assignment to APNIC and IRINN to ensure adherence to policies and guidelines set by APNIC and IRINN for responsible use of IP address space. They are allocated / assigned to customers based upon documented justification. Fab Five Network Pvt. Ltd. will make necessary allocations within 7 business days of the completed justification for reaching us." }],
  [{ text: "Please fill out the necessary details in the justification form below." }],
];

const DECLARATION = "(a) Customer /subscriber confirm & accept to maintain centralized authentication for internet service including Wi-Fi usage. (b) Customer /subscriber confirm & accept to maintain NAT SYS log parameters for three (3) years for any NAT mechanism deployed.(c) Customer/subscriber accepts & conform that he is not running any of the activities Covered Under other Service provider (OSP) license issued by Department of Telecommunication (DOT).";

// The 12 questions; `crm` rows are read-only (filled from the customer record).
const QUESTIONS = [
  { label: "Organization Name", crm: "organizationName" },
  { label: "Address", crm: "address" },
  { label: "Customer IP administrator's name", crm: "ipAdminName" },
  { label: "Contact no.", crm: "contactNo" },
  // Starts as the customer's email in the CRM; can be changed for this form.
  { label: "Email ID", field: "email", type: "email", required: true },
  { label: "Bandwidth requirement", field: "bandwidthRequirement", placeholder: "e.g. 100 Mbps" },
  { label: "Is the customer using public IP New Link addresses? If so, details of IP addresses including addresses space, provider, utilization of allocated addresses space (Use extra sheets if necessary)", field: "existingPublicIps", multiline: true },
  { label: "Pictorial representation of current As attached / Network Layout. (Use extra sheets if necessary)", field: "networkLayout", multiline: true, placeholder: "As attached" },
  { label: "Type of equipment / service and the IP New link / addresses currently used", field: "equipmentAndAddresses", multiline: true },
  { label: "No of IP addresses required", field: "ipAddressesRequired", type: "number", required: true },
  { label: "Reasons for new requisition", field: "requisitionReason", multiline: true },
  { label: "If single real IP address is not shared between multiple private IP addresses (NAT or Proxy), justify", field: "natJustification", multiline: true },
];

const USER_FIELDS = QUESTIONS.filter((q) => q.field).map((q) => q.field);
const EMPTY_ROW = { equipment: "", ipAddresses: "", remark: "" };
const MIN_ROWS = 4;
const MAX_ROWS = 20;
const DEFAULT_PLACE = "New Delhi";
const DIAGRAM_ACCEPT = ".pdf,.png,.jpg,.jpeg";

const formatAddress = (billing) => {
  const a = billing?.address || {};
  const parts = [a.street, [a.city, a.state].filter(Boolean).join(", ")].filter(Boolean).join(", ");
  return a.pincode ? `${parts}${parts ? " - " : ""}${a.pincode}` : parts;
};

const today = () => new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

const padRows = (rows) => [...rows, ...Array(Math.max(MIN_ROWS - rows.length, 0)).fill(null).map(() => ({ ...EMPTY_ROW }))];

// Borderless input that fills its table cell, like writing on the printed form.
const cellInput = "w-full bg-transparent px-2 py-1.5 text-[13px] text-gray-900 placeholder:text-gray-400 focus:outline-none focus:bg-sky-50 rounded";

function IpJustificationFormPage() {
  const { id: customerId, formId } = useParams();
  const navigate = useNavigate();
  const { user, allData } = useAuth();
  const isEdit = Boolean(formId);

  const customer = useMemo(() => allData?.customers?.find((c) => c._id === customerId), [allData, customerId]);
  const billingProfiles = customer?.billingProfile || [];

  // email: null until typed, so the CRM email shows (and is saved) by default.
  const [answers, setAnswers] = useState(() => ({ ...Object.fromEntries(USER_FIELDS.map((f) => [f, ""])), email: null }));
  const [rows, setRows] = useState(() => padRows([]));
  const [billingProfileId, setBillingProfileId] = useState("");
  const [place, setPlace] = useState(DEFAULT_PLACE);
  const [diagram, setDiagram] = useState(null);
  const [existing, setExisting] = useState(null);
  const [removeDiagram, setRemoveDiagram] = useState(false);
  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving] = useState(false);

  const managedBy = customer?.managedBy?._id || customer?.managedBy;
  const canManage = user?.role === "admin" ||
    (user?.role === "employee" && String(managedBy || "") === String(user?._id || user?.id || ""));

  // Editing: load the saved answers.
  useEffect(() => {
    if (!isEdit) return;
    let active = true;
    ipJustificationService.get(formId)
      .then(({ form }) => {
        if (!active) return;
        setExisting(form);
        setAnswers(Object.fromEntries(USER_FIELDS.map((f) => [f, form[f] ?? ""])));
        setRows(padRows((form.utilization || []).map((r) => ({ equipment: r.equipment || "", ipAddresses: r.ipAddresses || "", remark: r.remark || "" }))));
        setBillingProfileId(form.billingProfileId || "");
        setPlace(form.place ?? DEFAULT_PLACE);
      })
      .catch((err) => toast.error(err.response?.data?.message || "Couldn't load the form"))
      .finally(() => active && setLoading(false));
    return () => { active = false; };
  }, [isEdit, formId]);

  // Questions 1–5 as the CRM holds them now (the server refills them the same way on save).
  // One address: used as is. Several: the user picks one (nothing is assumed).
  const multipleAddresses = billingProfiles.length > 1;
  const billing = billingProfiles.find((p) => p._id === billingProfileId) || (multipleAddresses ? null : billingProfiles[0]);
  const crmValues = {
    organizationName: customer?.name || "",
    address: formatAddress(billing),
    ipAdminName: customer?.person || "",
    contactNo: customer?.mobile || "",
  };

  const setAnswer = (field, value) => setAnswers((prev) => ({ ...prev, [field]: value }));
  // A user field's current value; email falls back to the CRM email until it is typed.
  const valueOf = (field) => (field === "email" && answers.email === null ? customer?.email || "" : answers[field] ?? "");
  const setRow = (index, key, value) => setRows((prev) => prev.map((r, i) => (i === index ? { ...r, [key]: value } : r)));

  const handleSave = async (e) => {
    e.preventDefault();
    const ipCount = Number(answers.ipAddressesRequired);
    if (!Number.isInteger(ipCount) || ipCount < 1) return toast.error("Enter the number of IP addresses required (question 10)");
    if (multipleAddresses && !billing) return toast.error("Choose the customer's address for the form (question 2)");

    const formData = new FormData();
    USER_FIELDS.forEach((f) => formData.append(f, valueOf(f)));
    const filled = rows.filter((r) => r.equipment.trim() || r.ipAddresses.trim() || r.remark.trim());
    formData.append("utilization", JSON.stringify(filled));
    if (billing?._id) formData.append("billingProfileId", billing._id);
    formData.append("place", place.trim());
    if (diagram) formData.append("networkDiagram", diagram);
    if (isEdit && removeDiagram && !diagram) formData.append("removeNetworkDiagram", "true");

    setSaving(true);
    const result = await handleRequest(
      () => (isEdit ? ipJustificationService.update(formId, formData) : ipJustificationService.create(customerId, formData)),
      isEdit ? "Form updated" : "Form created",
    );
    setSaving(false);
    if (result) navigate(`/customer/${customerId}`);
  };

  if (!customer) return <p className="p-6 text-sm text-gray-500">Loading customer…</p>;
  if (!canManage) return <p className="p-6 text-sm text-gray-500">Only admins and the employee managing this customer can fill in this form.</p>;
  if (loading) return <p className="p-6 text-sm text-gray-500">Loading form…</p>;
  if (existing?.status === "Signed") {
    return <p className="p-6 text-sm text-gray-500">Form {existing.formNumber} is signed and can no longer be changed.</p>;
  }

  return (
    <form onSubmit={handleSave} className="p-4 md:p-6">
      <div className="max-w-[860px] mx-auto mb-4 flex items-center justify-between gap-3">
        <Link to={`/customer/${customerId}`} className="flex items-center gap-1.5 text-sm text-gray-600 hover:text-gray-900">
          <ArrowLeft size={16} /> Back to customer
        </Link>
        <button type="submit" disabled={saving}
          className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white px-4 py-2 rounded text-sm font-semibold shadow">
          <Save size={16} /> {saving ? "Saving…" : isEdit ? "Save changes" : "Save form"}
        </button>
      </div>

      {/* The "paper": same order and wording as the generated PDF. */}
      <div className="max-w-[860px] mx-auto bg-white shadow-md border border-gray-200 px-6 md:px-12 py-10 text-[13px] text-gray-800 leading-relaxed">
        <div className="flex items-start justify-between gap-6 border-b-2 border-orange-500 pb-4">
          <div className="text-[11px] text-gray-600 leading-snug">
            <p className="font-bold text-[13px] text-gray-900">FAB FIVE NETWORK PRIVATE LIMITED</p>
            <p>Plot No.2456-A, Street No 3, Tirthankar Nagar Jain Nagar, New Delhi, 110081</p>
            <p>E-Mail:- info@fab5network.com, www.fab5network.com</p>
          </div>
          <img src="/fab5.svg" alt="FAB5" className="h-12 w-auto" />
        </div>

        <h1 className="text-center text-lg font-bold text-orange-600 mt-6">Customer IP Address Justification Form</h1>
        <p className="text-right text-xs text-gray-500 mt-1">
          {existing ? `Form No: ${existing.formNumber}` : "Form No: assigned on save"}  ·  Date: {today()}
        </p>

        <div className="mt-4 flex flex-col gap-3 text-justify">
          {INTRO.map((runs, i) => (
            <p key={i}>{runs.map((run, j) => (run.bold ? <strong key={j}>{run.text}</strong> : <span key={j}>{run.text}</span>))}</p>
          ))}
        </div>

        <table className="w-full mt-5 border-collapse border border-gray-400">
          <tbody>
            {QUESTIONS.map((q, i) => (
              <tr key={q.label} className="align-top">
                <td className="border border-gray-400 w-10 text-center py-1.5">{i + 1}</td>
                <td className="border border-gray-400 w-[45%] px-2 py-1.5">
                  {q.label}{q.required && <span className="text-red-600"> *</span>}
                </td>
                <td className={`border border-gray-400 p-0 ${q.crm ? "bg-gray-50" : ""}`}>
                  {q.crm ? (
                    <div className="flex items-start gap-2 px-2 py-1.5" title="Filled from the CRM: change it on the customer record">
                      {q.crm === "address" && multipleAddresses ? (
                        <select value={billing?._id || ""} onChange={(e) => setBillingProfileId(e.target.value)} required
                          title="This customer has more than one address: choose the one for this form"
                          className={`w-full rounded border bg-white px-1.5 py-1 text-[13px] focus:outline-none focus:ring-1 focus:ring-indigo-400 ${billing ? "border-gray-300 text-gray-800" : "border-amber-400 text-amber-700"}`}>
                          <option value="" disabled>Select address ({billingProfiles.length} on record)</option>
                          {billingProfiles.map((p) => (
                            <option key={p._id} value={p._id}>{p.label ? `${p.label}: ` : ""}{formatAddress(p)}</option>
                          ))}
                        </select>
                      ) : (
                        <span className="flex-1 text-gray-800">{crmValues[q.crm] || <em className="text-red-600">Missing in CRM</em>}</span>
                      )}
                      {!(q.crm === "address" && multipleAddresses) && <Lock size={12} className="text-gray-400 mt-1 shrink-0" />}
                    </div>
                  ) : q.multiline ? (
                    <textarea rows={2} value={answers[q.field]} placeholder={q.placeholder}
                      onChange={(e) => setAnswer(q.field, e.target.value)} className={`${cellInput} resize-y`} maxLength={1000} />
                  ) : (
                    <input type={q.type || "text"} min={q.type === "number" ? 1 : undefined} step={q.type === "number" ? 1 : undefined}
                      value={valueOf(q.field)} placeholder={q.placeholder} required={q.required}
                      onChange={(e) => setAnswer(q.field, e.target.value)} className={cellInput} maxLength={q.type ? undefined : 100} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-1 text-[11px] text-gray-500 flex items-center gap-1">
          <Lock size={11} /> Rows 1–4 come from the customer record in the CRM; edit the customer to change them (if the customer has several addresses, choose one in row 2). Row 5 starts as the customer's email and can be changed.
        </p>

        <table className="w-full mt-6 border-collapse border border-gray-400">
          <thead>
            <tr><th colSpan={4} className="border border-gray-400 bg-gray-100 py-1.5 font-bold">IP Address Utilization Details up to /32 Levels</th></tr>
            <tr className="text-xs">
              <th className="border border-gray-400 px-2 py-1.5 text-left font-bold w-[55%]">Equipment (Example: -Router Number of IP port, Firewall, Remarks addresses SMTP/POP3 servers, FTP/Web servers etc)</th>
              <th className="border border-gray-400 px-2 py-1.5 font-bold w-[28%]">No of IP address</th>
              <th className="border border-gray-400 px-2 py-1.5 font-bold">Remark</th>
              <th className="border border-gray-400 w-8" aria-label="Remove row" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                <td className="border border-gray-400 p-0">
                  <input value={row.equipment} onChange={(e) => setRow(i, "equipment", e.target.value)} className={cellInput} maxLength={300} />
                </td>
                <td className="border border-gray-400 p-0">
                  <input value={row.ipAddresses} onChange={(e) => setRow(i, "ipAddresses", e.target.value)} maxLength={500}
                    placeholder="103.10.20.5, 103.10.20.0/29" title="IP addresses, CIDR blocks (103.10.20.0/29) or ranges (103.10.20.5-103.10.20.9), comma separated"
                    className={`${cellInput} text-center`} />
                </td>
                <td className="border border-gray-400 p-0">
                  <input value={row.remark} onChange={(e) => setRow(i, "remark", e.target.value)} className={`${cellInput} text-center`} maxLength={300} />
                </td>
                <td className="border border-gray-400 text-center">
                  <button type="button" title="Remove row" disabled={rows.length <= 1}
                    onClick={() => setRows((prev) => padRows(prev.filter((_, j) => j !== i)))}
                    className="p-1 text-gray-400 hover:text-red-600 disabled:opacity-30">
                    <Trash2 size={13} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" disabled={rows.length >= MAX_ROWS} onClick={() => setRows((prev) => [...prev, { ...EMPTY_ROW }])}
          className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-800 disabled:opacity-40">
          <Plus size={14} /> Add row
        </button>

        <p className="mt-5 text-justify">{DECLARATION}</p>
        <p className="mt-2 font-bold">Please attach a detailed network diagram clearly mentioning internal distribution of public IP addresses</p>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <label className={`relative flex items-center gap-2 border-2 border-dashed rounded-lg px-3 py-2 text-xs cursor-pointer ${diagram ? "border-emerald-400 bg-emerald-50 text-emerald-800" : "border-gray-300 hover:border-indigo-400 text-gray-600"}`}>
            <Paperclip size={14} />
            <span>{diagram ? diagram.name : existing?.networkDiagram?.url && !removeDiagram ? "Replace network diagram (PDF, PNG or JPEG)" : "Attach network diagram (PDF, PNG or JPEG)"}</span>
            <input type="file" accept={DIAGRAM_ACCEPT} onChange={(e) => setDiagram(e.target.files?.[0] || null)} className="absolute inset-0 opacity-0 cursor-pointer" />
          </label>
          {existing?.networkDiagram?.url && !diagram && !removeDiagram && (
            <span className="flex items-center gap-2 text-xs text-gray-600">
              Attached: <a href={existing.networkDiagram.url} target="_blank" rel="noopener noreferrer" className="text-indigo-600 underline">{existing.networkDiagram.fileName}</a>
              <button type="button" onClick={() => setRemoveDiagram(true)} className="text-red-600 hover:underline">Remove</button>
            </span>
          )}
          {removeDiagram && !diagram && (
            <span className="text-xs text-gray-600">Diagram will be removed. <button type="button" onClick={() => setRemoveDiagram(false)} className="text-indigo-600 hover:underline">Undo</button></span>
          )}
          {diagram && <button type="button" onClick={() => setDiagram(null)} className="text-xs text-red-600 hover:underline">Clear</button>}
        </div>
        <p className="mt-1 text-[11px] text-gray-500">The diagram is added to the end of the PDF, so the customer signs it with the form.</p>

        <div className="mt-12 grid grid-cols-3 gap-6 text-xs text-gray-700">
          <div><div className="h-12 border border-dashed border-gray-300 rounded mb-1 flex items-center justify-center text-[10px] text-gray-400">Signed by the customer</div>Subscriber Signature</div>
          <div className="self-end">
            <div className="flex items-end gap-2 border-b border-gray-400 pb-1">
              <span>Date</span>
              <span className="text-[11px] text-gray-400 italic">filled in when the customer eSigns</span>
            </div>
          </div>
          <div className="self-end">
            <label className="flex items-end gap-2 border-b border-gray-400">
              <span className="pb-1">Place</span>
              <input value={place} onChange={(e) => setPlace(e.target.value)} maxLength={100} className={`${cellInput} py-1`} />
            </label>
          </div>
        </div>
      </div>

      <div className="max-w-[860px] mx-auto mt-4 flex justify-end">
        <button type="submit" disabled={saving}
          className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white px-4 py-2 rounded text-sm font-semibold shadow">
          <Save size={16} /> {saving ? "Saving…" : isEdit ? "Save changes" : "Save form"}
        </button>
      </div>
    </form>
  );
}

export default IpJustificationFormPage;
