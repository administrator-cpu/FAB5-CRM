import React, { useEffect, useRef } from "react";

const TONES = {
  success: { icon: "bg-emerald-100 text-emerald-600", button: "bg-emerald-600 hover:bg-emerald-700" },
  danger: { icon: "bg-rose-100 text-rose-600", button: "bg-rose-600 hover:bg-rose-700" },
};

// Confirmation in the app's own style. Mount it to open it; children go between the title and the buttons.
// A native modal <dialog>, so it sits above everything, keeps the focus inside and closes on Escape.
const ConfirmDialog = ({ icon, tone = "success", wide = false, title, confirmLabel, busyLabel, busy = false, disabled = false, onConfirm, onClose, children }) => {
  const ref = useRef(null);
  const colors = TONES[tone];

  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const handleSubmit = (e) => {
    e.preventDefault();
    onConfirm();
  };

  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}
      onClick={(e) => { if (e.target === ref.current && !busy) onClose(); }}
      className={`m-auto w-[calc(100%-2rem)] ${wide ? "max-w-3xl" : "max-w-md"} rounded-2xl bg-white p-0 shadow-xl backdrop:bg-black/60`}
    >
      <form onSubmit={handleSubmit} className="p-6">
        <div className="flex items-center gap-3">
          <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${colors.icon}`}>{icon}</span>
          <h3 className="text-lg font-bold text-slate-800">{title}</h3>
        </div>
        <div className="mt-4 whitespace-normal text-sm text-slate-600">{children}</div>
        <div className="mt-6 flex gap-3">
          <button type="button" onClick={onClose} disabled={busy}
            className="flex-1 rounded-xl bg-slate-100 px-4 py-2.5 font-bold text-slate-600 transition hover:bg-slate-200 disabled:opacity-50">
            Cancel
          </button>
          <button type="submit" disabled={busy || disabled}
            className={`flex-1 rounded-xl px-4 py-2.5 font-bold text-white transition disabled:opacity-50 ${colors.button}`}>
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
};

export default ConfirmDialog;
