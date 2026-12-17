import React, { useState } from "react";
import { FileDown, Upload, CheckCircle2, Clock, Lock, ExternalLink } from "lucide-react";
import toast from "react-hot-toast";
import { Link } from "react-router-dom";
import { useConnection } from "../../Context/ConnectionContext";
import { EsignStatusNote, EsignSignerForm } from "./EsignPanel";

// Signed copies can be replaced until the order is first approved (mirrors the backend rule). When an
// edited order got new documents, only an approval after they were generated locks them.
const isLocked = (connection) => {
  if (!["Pending", "Rejected"].includes(connection.status)) return true;
  const since = connection.generatedDocuments?.caf?.generatedAt;
  return (connection.history || []).some((entry) =>
    ["APPROVED", "ACTIVATED"].includes(entry.action) && (!since || !entry.date || new Date(entry.date) > new Date(since)));
};

const DocumentRow = ({ title, unsigned, signed, esign, file, onFileChange, canUpload, inputName }) => (
  <div className="flex flex-col gap-3 p-4 bg-gray-50 border border-gray-200 rounded-lg">
    <div className="flex items-center justify-between gap-2">
      <span className="text-sm font-bold text-gray-800">{title}</span>
      {signed ? (
        <span className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
          <CheckCircle2 size={12} /> Signed
        </span>
      ) : (
        <span className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
          <Clock size={12} /> Pending signature
        </span>
      )}
    </div>

    <div className="flex flex-wrap gap-2">
      {unsigned?.url && (
        <a href={unsigned.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-indigo-600 bg-indigo-50 hover:bg-indigo-100 rounded transition-colors">
          <FileDown size={14} /> Unsigned {title}
        </a>
      )}
      {signed?.url && (
        <a href={signed.url} target="_blank" rel="noopener noreferrer" title={signed.fileName} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded transition-colors">
          <ExternalLink size={14} /> Signed {title}
        </a>
      )}
    </div>

    {esign && (!signed || esign.status === "COMPLETED") && <EsignStatusNote esign={esign} />}

    {canUpload && (
      <label className={`relative flex items-center gap-2 border-2 border-dashed rounded-lg px-3 py-2 text-xs cursor-pointer transition-all ${file ? "border-emerald-400 bg-emerald-50 text-emerald-800" : "border-gray-300 hover:border-blue-400 text-gray-600"}`}>
        <Upload size={14} className="shrink-0" />
        <span className="truncate">{file ? file.name : `${signed ? "Replace" : "Upload"} signed ${title}`}</span>
        <input type="file" name={inputName} accept=".pdf, image/*" onChange={onFileChange} className="absolute inset-0 w-full h-full opacity-0 cursor-pointer" />
      </label>
    )}
  </div>
);

// Admins and the employee managing this customer get the full card (unsigned downloads + uploads).
// Owners (approvers) get a read-only view of the signed CAF / PO so they can check them before approving.
const SigningDocuments = ({ connection, user, onUploaded }) => {
  const { uploadSignedDocuments, sendForEsign } = useConnection();
  const [files, setFiles] = useState({ caf: null, purchaseOrder: null });
  const [isUploading, setIsUploading] = useState(false);

  const isAdmin = user?.role === "admin";
  const isManagingEmployee = user?.role === "employee" &&
    String(connection?.customer?.managedBy || "") === String(user?._id || user?.id || "");
  const isOwner = user?.role === "owner";
  if (!isAdmin && !isManagingEmployee && !isOwner) return null;
  const canManage = isAdmin || isManagingEmployee;

  const generated = connection?.generatedDocuments;
  const hasGenerated = Boolean(generated?.caf?.url || generated?.po?.url);
  const signedCaf = connection.caf?.url ? connection.caf : null;
  const signedPo = (connection.purchaseOrders || []).find((po) => po.requestType === "CREATED" && po.url) || null;

  // Managers see this card for generate-then-sign connections (older ones use Connection Documents).
  // Owners don't see Connection Documents, so they get the signed CAF / PO here for any connection.
  if (canManage ? !hasGenerated : !hasGenerated && !signedCaf && !signedPo) return null;

  const locked = isLocked(connection);
  const canUpload = canManage && !locked;
  const pending = !signedCaf || !signedPo;

  // Latest eSign request per document (newest is last in the array).
  // A combined CAF & PO request (CAF_PO, one document for the customer) counts for both rows.
  const latestEsign = (docType) =>
    [...(connection.esignRequests || [])].reverse()
      // Requests sent for an earlier version of an edited order don't count.
      .find((request) => request.status !== "SUPERSEDED" && (request.docType === docType || request.docType === "CAF_PO")) || null;
  const esignCaf = latestEsign("CAF");
  const esignPo = latestEsign("PO");
  // eSign covers new single orders only for now (not bulk batches or modifications).
  const isNewOrder = !(connection.history || []).some((entry) =>
    ["UPGRADE", "DOWNGRADE", "SHIFTING", "RATE_REVISION", "IP_ADDITION"].includes(entry.action));
  const canEsign = canUpload && pending && !connection.bulkBatch && isNewOrder;
  const unsentDocs = [!signedCaf && !esignCaf && "CAF", !signedPo && !esignPo && "PO"].filter(Boolean);

  const handleSendEsign = async (signers) => {
    const result = await sendForEsign(connection._id, {
      signers,
      // First send covers what hasn't gone out yet; "Send again" resends every unsigned document.
      ...(unsentDocs.length > 0 && { documents: unsentDocs }),
    });
    if (result) onUploaded?.();
    return result;
  };

  const handleFileChange = (e) => {
    const { name, files: selected } = e.target;
    setFiles((prev) => ({ ...prev, [name]: selected[0] || null }));
  };

  const handleUpload = async () => {
    if (!files.caf && !files.purchaseOrder) return toast.error("Choose the signed CAF and/or PO first");
    const formData = new FormData();
    if (files.caf) formData.append("caf", files.caf);
    if (files.purchaseOrder) formData.append("purchaseOrder", files.purchaseOrder);

    setIsUploading(true);
    const result = await uploadSignedDocuments(connection._id, formData);
    setIsUploading(false);
    if (result) {
      setFiles({ caf: null, purchaseOrder: null });
      onUploaded?.();
    }
  };

  return (
    <div className="bg-white p-5 rounded-xl shadow-sm border border-gray-100 mt-6">
      <div className="flex items-center justify-between border-b pb-2 mb-4">
        <h2 className="text-xs font-bold uppercase tracking-wider text-gray-400">Signing Documents</h2>
        {locked && (
          <span className="flex items-center gap-1 text-[11px] font-semibold text-gray-500">
            <Lock size={12} /> Locked after approval
          </span>
        )}
      </div>

      {connection.bulkBatch && canManage && !locked && (
        <p className="text-xs text-indigo-800 bg-indigo-50 border border-indigo-200 rounded-lg px-3 py-2 mb-4">
          This connection was created in a bulk upload — its CAF and PO cover every connection of that batch.
          Send them for eSign or upload the signed copies once from{" "}
          <Link to={`/customer/${connection.customer?._id || connection.customer}/bulk`} className="font-semibold underline">Import Connections</Link>
          {" "}to add them to all of them, or upload here to replace them for this connection only.
        </p>
      )}

      {pending && !locked && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-4">
          {canManage
            ? "Send the CAF and PO for eSign below (the signed copies come back here automatically), or download them, get them signed by hand and upload the signed copies. The order can't be approved until both signed documents are in."
            : "The signed CAF and PO haven't both been uploaded yet. The order can be approved once they are."}
        </p>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <DocumentRow title="CAF" inputName="caf" unsigned={canManage ? generated?.caf : null} signed={signedCaf}
          esign={canManage ? esignCaf : null} file={files.caf} onFileChange={handleFileChange} canUpload={canUpload} />
        <DocumentRow title="PO" inputName="purchaseOrder" unsigned={canManage ? generated?.po : null} signed={signedPo}
          esign={canManage ? esignPo : null} file={files.purchaseOrder} onFileChange={handleFileChange} canUpload={canUpload} />
      </div>

      {canEsign && (
        <div className="mt-4">
          <EsignSignerForm
            defaultSigner={{ name: connection.customer?.person, email: connection.customer?.email }}
            sendLabel={unsentDocs.length > 0 ? `Send ${unsentDocs.join(" & ")} for eSign` : "Send again"}
            description={unsentDocs.length === 2
              ? "The CAF and PO go as one document, so each signer signs once. Once everyone has signed, the signed copies are saved here automatically."
              : "Once everyone has signed, the signed copies are saved here automatically."}
            onSend={handleSendEsign}
          />
        </div>
      )}

      {canUpload && (files.caf || files.purchaseOrder) && (
        <div className="flex justify-end mt-4">
          <button type="button" onClick={handleUpload} disabled={isUploading}
            className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white px-4 py-2 rounded text-sm font-semibold shadow transition">
            <Upload size={16} /> {isUploading ? "Uploading..." : "Upload signed documents"}
          </button>
        </div>
      )}
    </div>
  );
};

export default SigningDocuments;
