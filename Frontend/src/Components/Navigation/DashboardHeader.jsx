import React, { useState, useEffect } from "react";
import SearchBar from "./SearchBar";
import { useAuth } from "../../Context/AuthContext";
import toast from "react-hot-toast";
import { FileSpreadsheet, Loader2, Wrench } from "lucide-react";
import { Link } from "react-router-dom";
import { ipJustificationService } from "../../Services/ipJustificationService";

function DashboardHeader() {
  const { user } = useAuth();
  const [now, setNow] = useState(new Date());
  const [exporting, setExporting] = useState(false);

  // Admins only: Excel of customers' IP addresses, from their IP Address Justification Forms.
  const exportIps = async () => {
    setExporting(true);
    try {
      await ipJustificationService.exportIpAddresses();
    } catch {
      toast.error("Couldn't download the IP address Excel");
    } finally {
      setExporting(false);
    }
  };

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const time = now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: true });
  const date = now.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
  const firstName = (user?.name || "there").split(" ")[0];

  return (
    <header style={{ display: "flex", alignItems: "center", gap: 24, padding: "4px 0" }}>
      <div style={{ flex: "1 1 auto", maxWidth: 560 }}>
        <SearchBar />
      </div>

      <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 18, flex: "0 0 auto" }}>
        {(user?.role === "admin" || user?.canSendMaintenanceMail) && (
          <Link to="/maintenance-mail" title="Mail customers about a planned maintenance"
            style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 14px", borderRadius: 12, border: "1px solid #ddd8f0",
              background: "#fff", color: "#4f46e5", fontSize: 13, fontWeight: 600 }}>
            <Wrench size={15} /> Maintenance Mail
          </Link>
        )}
        {user?.role === "admin" && (
          <button type="button" onClick={exportIps} disabled={exporting} title="Download customers' IP addresses (Excel)"
            style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 14px", borderRadius: 12, border: "1px solid #ddd8f0",
              background: "#fff", color: "#4f46e5", fontSize: 13, fontWeight: 600, cursor: exporting ? "wait" : "pointer" }}>
            {exporting ? <Loader2 size={15} className="animate-spin" /> : <FileSpreadsheet size={15} />}
            Customer IPs
          </button>
        )}
        <span style={{ fontSize: 16, fontWeight: 600, color: "#1e1a33", letterSpacing: "-.01em" }}>
          Hello, {firstName}
        </span>
        <div
          style={{
            display: "flex", flexDirection: "column", alignItems: "center",
            padding: "8px 18px", borderRadius: 16, background: "#f4f2fb", minWidth: 128,
          }}
        >
          <span style={{ fontSize: 18, fontWeight: 600, letterSpacing: ".04em", color: "#1e1a33", fontVariantNumeric: "tabular-nums" }}>
            {time}
          </span>
          <span style={{ fontSize: 11.5, color: "#8a82a3", marginTop: 1 }}>{date}</span>
        </div>
      </div>
    </header>
  );
}

export default DashboardHeader;