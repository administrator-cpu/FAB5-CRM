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
  send: async (payload) => {
    const { data } = await api.post("/maintenance-mails/send", payload);
    return data;
  },
};
