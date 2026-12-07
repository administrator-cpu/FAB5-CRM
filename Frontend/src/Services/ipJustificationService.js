import api from "./api";

// Customer IP Address Justification Forms (backend: /api/ip-justification).
export const ipJustificationService = {
  list: async (customerId) => {
    const { data } = await api.get(`/ip-justification/customer/${customerId}`);
    return data;
  },
  get: async (formId) => {
    const { data } = await api.get(`/ip-justification/${formId}`);
    return data;
  },
  // formData: answers to questions 6–12, utilization (JSON string), optional networkDiagram file.
  create: async (customerId, formData) => {
    const { data } = await api.post(`/ip-justification/customer/${customerId}`, formData);
    return data;
  },
  update: async (formId, formData) => {
    const { data } = await api.put(`/ip-justification/${formId}`, formData);
    return data;
  },
  // Only a form that was never sent for eSign and isn't signed can be deleted.
  remove: async (formId) => {
    const { data } = await api.delete(`/ip-justification/${formId}`);
    return data;
  },
  sendForEsign: async (formId, payload) => {
    const { data } = await api.post(`/ip-justification/${formId}/esign`, payload);
    return data;
  },
  // Excel of customers' IP addresses (all customers for admin/owner, own customers for employees).
  exportIpAddresses: async () => {
    const response = await api.get("/ip-justification/export", { responseType: "blob" });
    const url = URL.createObjectURL(response.data);
    const link = document.createElement("a");
    link.href = url;
    link.download = `Customer_IP_Addresses_${new Date().toLocaleDateString("en-CA")}.xlsx`;
    link.click();
    URL.revokeObjectURL(url);
  },
  // formData: file "signedForm"
  uploadSigned: async (formId, formData) => {
    const { data } = await api.patch(`/ip-justification/${formId}/signed`, formData);
    return data;
  },
};
