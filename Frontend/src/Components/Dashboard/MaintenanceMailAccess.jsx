import React, { useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { KeyRound, Loader2, Search, X } from "lucide-react";
import { maintenanceMailService } from "../../Services/maintenanceMailService";

// Admins choose which users (any role but admin) may use the maintenance mail page and send mails.

const ROLE_LABELS = {
  employee: "Employee", owner: "Owner", project_manager: "Project manager", order_generation: "Order generation",
};
const focusRing = "focus:outline-none focus-visible:ring-2 focus-visible:ring-[#6c5ce7] focus-visible:ring-offset-2";

const Toggle = ({ checked, disabled, onChange, label }) => (
  <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={onChange}
    className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${focusRing} ${checked ? "bg-[#6c5ce7]" : "bg-[#d9d4ea]"}`}>
    <span className={`absolute left-0 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-[22px]" : "translate-x-0.5"}`} />
  </button>
);

const MaintenanceMailAccess = ({ onClose }) => {
  const ref = useRef(null);
  const [users, setUsers] = useState(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(new Set());

  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    maintenanceMailService.listAccess()
      .then((data) => setUsers(data.users))
      .catch(() => setFailed(true));
  }, []);

  const toggle = async (user) => {
    const allowed = !user.allowed;
    setSaving((s) => new Set(s).add(user._id));
    setUsers((list) => list.map((u) => (u._id === user._id ? { ...u, allowed } : u)));
    try {
      const data = await maintenanceMailService.setAccess(user._id, allowed);
      toast.success(data.message);
    } catch (error) {
      setUsers((list) => list.map((u) => (u._id === user._id ? { ...u, allowed: !allowed } : u)));
      toast.error(error.response?.data?.message || "Couldn't change the access");
    } finally {
      setSaving((s) => { const next = new Set(s); next.delete(user._id); return next; });
    }
  };

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (users || []).filter((u) => !q || [u.name, u.email, ROLE_LABELS[u.role] || u.role].some((v) => String(v || "").toLowerCase().includes(q)));
  }, [users, query]);
  const allowedCount = (users || []).filter((u) => u.allowed).length;

  return (
    <dialog ref={ref} aria-labelledby="mm-access-title" onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
      className="m-auto w-[calc(100%-2rem)] max-w-xl rounded-2xl bg-white p-0 shadow-xl backdrop:bg-black/60">
      <div className="flex items-start gap-3 border-b border-[#efebf8] px-6 pb-4 pt-5">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#f1edfc] text-[#6c5ce7]"><KeyRound size={19} /></span>
        <div className="min-w-0 flex-1">
          <h3 id="mm-access-title" className="text-[17px] font-bold text-[#1a1b21]">Who can send maintenance mails</h3>
          <p className="mt-0.5 text-[13px] text-[#6b6785]">
            Admins always can. Anyone switched on here can also open this page, send mails and see the history.
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className={`rounded-lg p-1.5 text-[#8a86a3] hover:bg-[#f6f3fd] hover:text-[#1a1b21] ${focusRing}`}>
          <X size={18} />
        </button>
      </div>

      <div className="px-6 pt-4">
        <label className="relative block">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#a39fb8]" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name, email or role" aria-label="Search users"
            className="w-full rounded-lg border border-[#e4def2] py-2 pl-9 pr-3 text-[14px] placeholder:text-[#a39fb8] focus:outline-none focus-visible:border-[#6c5ce7] focus-visible:ring-2 focus-visible:ring-[#6c5ce7]/25" />
        </label>
        {users && <p className="mt-2 text-[12px] text-[#8a86a3]">{allowedCount ? `${allowedCount} of ${users.length} users have access` : "Nobody but admins has access yet"}</p>}
      </div>

      <div className="max-h-[55vh] overflow-y-auto px-3 pb-4 pt-2">
        {failed && <p className="px-3 py-4 text-[14px] text-red-700">Couldn't load the users. Close this and try again.</p>}
        {!users && !failed && <Loader2 size={20} className="mx-3 my-4 animate-spin text-[#a39fb8]" aria-label="Loading" />}
        {users && !shown.length && <p className="px-3 py-4 text-[14px] text-[#6b6785]">{users.length ? "No users match your search." : "There are no users other than admins."}</p>}
        <ul>
          {shown.map((u) => (
            <li key={u._id} className="flex items-center gap-4 rounded-lg px-3 py-2.5 hover:bg-[#fbfaff]">
              <div className="min-w-0 flex-1">
                <p className={`truncate text-[14px] font-medium ${u.isActive ? "text-[#1a1b21]" : "text-[#a39fb8]"}`}>
                  {u.name || u.email}
                  {!u.isActive && <span className="ml-2 text-[12px] font-normal">account disabled</span>}
                </p>
                <p className="truncate text-[12px] text-[#8a86a3]">{ROLE_LABELS[u.role] || u.role} · {u.email}</p>
              </div>
              <Toggle checked={u.allowed} disabled={saving.has(u._id)} onChange={() => toggle(u)}
                label={`${u.allowed ? "Remove" : "Give"} maintenance mail access for ${u.name || u.email}`} />
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
};

export default MaintenanceMailAccess;
