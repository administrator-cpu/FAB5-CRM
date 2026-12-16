import api from "./api";

// Vendor (Airtel) mails queued by terminations, extensions and retentions; admins send or decline them
// (backend: /api/vendor-mails).
export const vendorMailService = {
  listPending: async () => {
    const { data } = await api.get("/vendor-mails");
    return data;
  },
  // Who sending it would email: { status: "Ready" | "Skipped" | "Failed", to, cc, error }.
  preview: async (connectionId, mailId) => {
    const { data } = await api.get(`/vendor-mails/${connectionId}/${mailId}`);
    return data;
  },
  send: async (connectionId, mailId) => {
    const { data } = await api.post(`/vendor-mails/${connectionId}/${mailId}/send`);
    return data;
  },
  decline: async (connectionId, mailId) => {
    const { data } = await api.post(`/vendor-mails/${connectionId}/${mailId}/decline`);
    return data;
  },
};
