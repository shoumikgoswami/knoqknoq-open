import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "./strings";

export interface PrivacyProps {
  retentionDays: number;
  notice: string;
  hasThread: boolean;
  onClose(): void;
  onGetLink(): Promise<string>;
  onDownload(): Promise<void>;
  onDelete(): Promise<void>;
}

export function PrivacyDialog(p: PrivacyProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [confirming, setConfirming] = useState(false);
  const [msg, setMsg] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState("");

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (typeof d.showModal === "function") d.showModal(); else d.setAttribute("open", "");
    return () => { if (d.open) d.close(); };
  }, []);

  async function run(fn: () => Promise<void>, ok?: string) {
    setBusy(true);
    setMsg("");
    try { await fn(); if (ok) setMsg(ok); } catch { setMsg(t.errGeneric); }
    setBusy(false);
  }

  /** Copies the private link; when the clipboard is blocked, shows it for manual copying instead. */
  async function copyLink() {
    setLink("");
    const url = await p.onGetLink();
    try { await navigator.clipboard.writeText(url); setMsg(t.copied); } catch { setLink(url); setMsg(t.copyBlocked); }
  }

  return (
    <dialog ref={ref} class="dlg" aria-labelledby="pv-title" onClose={p.onClose} onCancel={(e) => { if (confirming) { e.preventDefault(); setConfirming(false); } }}>
      {confirming ? (
        <div>
          <h2 id="pv-title">{t.delConfirmTitle}</h2>
          <p>{t.delConfirmBody}</p>
          <div class="drow">
            <button type="button" class="btn secondary" autofocus onClick={() => setConfirming(false)}>{t.cancel}</button>
            <button type="button" class="btn danger" disabled={busy} onClick={() => run(async () => { await p.onDelete(); p.onClose(); })}>{t.delConfirm}</button>
          </div>
        </div>
      ) : (
        <div>
          <h2 id="pv-title">{t.privacyTitle}</h2>
          <p>{t.retention(p.retentionDays)}</p>
          <p>{p.notice}</p>
          {p.hasThread ? (
            <ul class="actions">
              <li><button type="button" class="btn secondary" disabled={busy} onClick={() => run(copyLink)}>{t.copyLink}</button>
                {link && (
                  <div class="field copy-fallback">
                    <label for="pv-link">{t.copyManual}</label>
                    <input id="pv-link" type="text" readOnly value={link} onFocus={(e) => (e.target as HTMLInputElement).select()} />
                  </div>
                )}
              </li>
              <li><button type="button" class="btn secondary" disabled={busy} onClick={() => run(p.onDownload)}>{t.download}</button></li>
              <li><button type="button" class="btn danger-outline" disabled={busy} onClick={() => setConfirming(true)}>{t.del}</button></li>
            </ul>
          ) : <p class="muted">No chat has started yet, so there is nothing stored.</p>}
          <p role="status" class="muted">{msg}</p>
          <div class="drow"><button type="button" class="btn primary" autofocus onClick={() => ref.current?.close()}>{t.close}</button></div>
        </div>
      )}
    </dialog>
  );
}
