import api from "./api";

// Admin decisions on termination, extension and retention requests (backend: /api/churn-requests).
export const churnRequestService = {
  listPending: async () => {
    const { data } = await api.get("/churn-requests");
    return data;
  },
  approve: async (connectionId, requestId) => {
    const { data } = await api.patch(`/churn-requests/${connectionId}/${requestId}/approve`);
    return data;
  },
  reject: async (connectionId, requestId, reason) => {
    const { data } = await api.patch(`/churn-requests/${connectionId}/${requestId}/reject`, { reason });
    return data;
  },
  // Who approving the request would email: { status: "Ready" | "Skipped" | "Failed", to, cc, error }.
  previewVendorMail: async (connectionId, requestId) => {
    const { data } = await api.get(`/churn-requests/${connectionId}/${requestId}/vendor-mail`);
    return data;
  },
  // Only for an approved request whose vendor mail failed.
  resendVendorMail: async (connectionId, requestId) => {
    const { data } = await api.post(`/churn-requests/${connectionId}/${requestId}/vendor-mail`);
    return data;
  },
};
