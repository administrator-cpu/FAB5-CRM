import api from "./api";

// Planned-maintenance mails to customers (backend: /api/maintenance-mails).
export const maintenanceMailService = {
  // [{ lsi, connections: [{ _id, fabCircuitId, telecoCircuitId, provider, status, customer, problem }] }]
  lookup: async (lsis) => {
    const { data } = await api.post("/maintenance-mails/lookup", { lsis });
    return data;
  },
  // { subject, html, recipients, skipped }: the mail the first customer would get, and who all get one.
  preview: async (payload) => {
    const { data } = await api.post("/maintenance-mails/preview", payload);
    return data;
  },
  // { sends, page, pages, total }: sent maintenance mails, newest first.
  history: async (page = 1) => {
    const { data } = await api.get("/maintenance-mails/history", { params: { page } });
    return data;
  },
  // Admins: every user but admins, with whether they may use maintenance mails.
  listAccess: async () => {
    const { data } = await api.get("/maintenance-mails/access");
    return data;
  },
  setAccess: async (userId, allowed) => {
    const { data } = await api.patch(`/maintenance-mails/access/${userId}`, { allowed });
    return data;
  },
  // Cancelled / Completed mail to the customers of one send. type: "Cancelled" | "Completed".
  followUpPreview: async (id, payload) => {
    const { data } = await api.post(`/maintenance-mails/${id}/follow-up/preview`, payload);
    return data;
  },
  followUpSend: async (id, payload) => {
    const { data } = await api.post(`/maintenance-mails/${id}/follow-up/send`, payload);
    return data;
  },
  send: async (payload) => {
    const { data } = await api.post("/maintenance-mails/send", payload);
    return data;
  },
};
