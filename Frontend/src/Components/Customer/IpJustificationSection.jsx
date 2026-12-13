import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FileDown, ExternalLink, CheckCircle2, Clock, Pencil, Send, Upload, Plus, Paperclip, Trash2 } from "lucide-react";
import toast from "react-hot-toast";
import { handleRequest } from "../../Services/handleRequest";
import { ipJustificationService } from "../../Services/ipJustificationService";
import ConfirmDialog from "../Utils/ConfirmDialog";
import { EsignStatusNote, EsignSignerForm } from "../Connection/EsignPanel";

// Customer IP Address Justification Forms on the customer page: unsigned and signed copies, eSign through
// DIVSign or a hand-signed upload. Admins and the employee managing the customer can create, edit and send;
// owners see the forms read-only.

const formatDate = (value) =>
  value ? new Date(value).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "";

const FileLink = ({ href, icon, label, tone }) => (
  <a href={href} target="_blank" rel="noopener noreferrer"
    className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors ${tone}`}>
    {icon} {label}
  </a>
);

const FormCard = ({ form, customer, canManage, onChanged }) => {
  const [showEsign, setShowEsign] = useState(false);
  const [file, setFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const signed = form.status === "Signed";
  // A draft can be deleted; once sent for eSign or signed it stays as a record.
  const canDelete = canManage && !signed && !form.signedDocument?.url && !(form.esignRequests || []).length;

  const handleDelete = async () => {
    setDeleting(true);
    const result = await handleRequest(() => ipJustificationService.remove(form._id), "Form deleted");
    setDeleting(false);
    setConfirmDelete(false);
    if (result) onChanged();
  };

  // Requests made stale by an edit aren't shown; the newest of the rest is.
  const latestEsign = [...(form.esignRequests || [])].reverse().find((r) => r.status !== "SUPERSEDED") || null;

  const handleSend = async (signers) => {
    const result = await handleRequest(() => ipJustificationService.sendForEsign(form._id, { signers }), "Sent for eSign");
    if (result) {
      setShowEsign(false);
      onChanged();
    }
    return result;
  };

  const handleUpload = async () => {
    if (!file) return toast.error("Choose the signed form first");
    const formData = new FormData();
    formData.append("signedForm", file);
    setUploading(true);
    const result = await handleRequest(() => ipJustificationService.uploadSigned(form._id, formData), "Signed form saved");
    setUploading(false);
    if (result) {
      setFile(null);
      onChanged();
    }
  };

  return (
    <div className="flex flex-col gap-3 p-4 bg-gray-50 border border-gray-200 rounded-lg">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-bold text-gray-800">{form.formNumber}</p>
          <p className="text-xs text-gray-500">
            {form.ipAddressesRequired} IP{form.ipAddressesRequired === 1 ? "" : "s"} requested · created {formatDate(form.createdAt)}
            {form.createdBy?.name ? ` by ${form.createdBy.name}` : ""}
          </p>
        </div>
        {signed ? (
          <span className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
            <CheckCircle2 size={12} /> Signed{form.signedDocument?.source === "esign" ? " (eSign)" : ""}
          </span>
        ) : (
          <span className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
            <Clock size={12} /> Pending signature
          </span>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        {form.generatedDocument?.url && (
          <FileLink href={form.generatedDocument.url} icon={<FileDown size={14} />} label="Unsigned form" tone="text-indigo-600 bg-indigo-50 hover:bg-indigo-100" />
        )}
        {form.signedDocument?.url && (
          <FileLink href={form.signedDocument.url} icon={<ExternalLink size={14} />} label="Signed form" tone="text-emerald-700 bg-emerald-50 hover:bg-emerald-100" />
        )}
        {form.networkDiagram?.url && (
          <FileLink href={form.networkDiagram.url} icon={<Paperclip size={14} />} label="Network diagram" tone="text-gray-700 bg-white border border-gray-200 hover:bg-gray-100" />
        )}
        {canManage && !signed && (
          <Link to={`/customer/${customer._id}/ip-justification/${form._id}/edit`}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-gray-700 bg-white border border-gray-200 hover:bg-gray-100 rounded">
            <Pencil size={14} /> Edit
          </Link>
        )}
        {canDelete && (
          <button type="button" onClick={() => setConfirmDelete(true)}
            title="Delete this form (only possible until it is sent for eSign)"
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-600 bg-white border border-red-200 hover:bg-red-50 rounded">
            <Trash2 size={14} /> Delete
          </button>
        )}
        {confirmDelete && (
          <ConfirmDialog icon={<Trash2 size={22} />} tone="danger" title={`Delete form ${form.formNumber}?`} confirmLabel="Delete" busyLabel="Deleting…"
            busy={deleting} onClose={() => setConfirmDelete(false)} onConfirm={handleDelete}>
            The form and its PDF are removed. This can't be undone.
          </ConfirmDialog>
        )}
      </div>

      {canManage && latestEsign && (!signed || latestEsign.status === "COMPLETED") && <EsignStatusNote esign={latestEsign} />}

      {canManage && !signed && (
        <>
          {showEsign ? (
            <EsignSignerForm
              defaultSigner={{ name: customer.person, email: customer.email }}
              sendLabel={latestEsign ? "Send again" : "Send form for eSign"}
              description="Once everyone has signed, the signed form is saved here automatically."
              onSend={handleSend}
            />
          ) : (
            <button type="button" onClick={() => setShowEsign(true)}
              className="self-start flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-sky-700 bg-white border border-sky-300 hover:bg-sky-50 rounded">
              <Send size={14} /> {latestEsign ? "Send again for eSign" : "Send for eSign"}
            </button>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <label className={`relative flex flex-1 min-w-[200px] items-center gap-2 border-2 border-dashed rounded-lg px-3 py-2 text-xs cursor-pointer ${file ? "border-emerald-400 bg-emerald-50 text-emerald-800" : "border-gray-300 hover:border-blue-400 text-gray-600"}`}>
              <Upload size={14} className="shrink-0" />
              <span className="truncate">{file ? file.name : "Or upload the form signed by hand"}</span>
              <input type="file" accept=".pdf, image/*" onChange={(e) => setFile(e.target.files?.[0] || null)} className="absolute inset-0 opacity-0 cursor-pointer" />
            </label>
            {file && (
              <button type="button" onClick={handleUpload} disabled={uploading}
                className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white px-4 py-2 rounded text-sm font-semibold shadow">
                <Upload size={16} /> {uploading ? "Uploading…" : "Upload"}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
};

function IpJustificationSection({ customer, user }) {
  const [forms, setForms] = useState([]);
  const [loaded, setLoaded] = useState(false);

  const managedBy = customer?.managedBy?._id || customer?.managedBy;
  const canManage = user?.role === "admin" ||
    (user?.role === "employee" && String(managedBy || "") === String(user?._id || user?.id || ""));
  const canView = canManage || user?.role === "owner";

  const customerId = customer?._id;
  const fetchForms = useCallback(() => ipJustificationService.list(customerId).then(({ forms: list }) => list || []), [customerId]);

  const showError = (err) => toast.error(err.response?.data?.message || "Couldn't load IP justification forms");

  // Reload after a send / upload.
  const load = useCallback(() => {
    fetchForms().then(setForms).catch(showError);
  }, [fetchForms]);

  useEffect(() => {
    if (!canView || !customerId) return undefined;
    let active = true;
    fetchForms()
      .then((list) => { if (active) setForms(list); })
      .catch((err) => { if (active) showError(err); })
      .finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, [canView, customerId, fetchForms]);

  if (!canView || !customer) return null;
  if (!canManage && loaded && forms.length === 0) return null;

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div>
          <h2 className="text-lg font-bold text-gray-800">IP Address Justification Forms</h2>
          <p className="text-xs text-gray-500">Fill in the form, send it for eSign (or upload a hand-signed copy); the unsigned and signed copies stay here.</p>
        </div>
        {canManage && (
          <Link to={`/customer/${customer._id}/ip-justification/new`}
            className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 rounded text-sm font-semibold shadow">
            <Plus size={16} /> New form
          </Link>
        )}
      </div>

      {!loaded ? (
        <p className="text-sm text-gray-500">Loading…</p>
      ) : forms.length === 0 ? (
        <p className="text-sm text-gray-500">No IP justification forms yet.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {forms.map((form) => (
            <FormCard key={form._id} form={form} customer={customer} canManage={canManage} onChanged={load} />
          ))}
        </div>
      )}
    </div>
  );
}

export default IpJustificationSection;
