"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, FilePlus2, FolderOpen, History, LoaderCircle, RefreshCw, RotateCcw, Save, X } from "lucide-react";
import {
  createGraphPersistenceClient,
  GraphPersistenceError,
  type CloudMapDocument,
  type CloudMapSummary,
} from "@/lib/client/graph-persistence";
import type { CanonicalGraph } from "@/lib/domain/graph-commands";
import styles from "./workspace-picker.module.css";

type Workspace = { id: string; name: string; slug: string };

type WorkspacePickerProps = {
  title: string;
  graph: CanonicalGraph | null;
  activeMap: Pick<CloudMapDocument, "id" | "workspaceId" | "revision"> | null;
  onOpenMap: (map: CloudMapDocument) => void;
  onMapCreated: (map: CloudMapDocument) => void;
  onMapSaved: (revision: number) => void;
  onUseLocalDraft: () => void;
};

const persistence = createGraphPersistenceClient();

function requestId(prefix: string) {
  return `${prefix}-${crypto.randomUUID()}`;
}

export function WorkspacePicker({
  title,
  graph,
  activeMap,
  onOpenMap,
  onMapCreated,
  onMapSaved,
  onUseLocalDraft,
}: WorkspacePickerProps) {
  const [open, setOpen] = useState(false);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState("");
  const [maps, setMaps] = useState<CloudMapSummary[]>([]);
  const [loadingWorkspaces, setLoadingWorkspaces] = useState(false);
  const [loadingMaps, setLoadingMaps] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<Array<{ revision: number; schema_version: number; created_at: string; created_by: string | null; note: string | null }>>([]);
  const [loadingRevisions, setLoadingRevisions] = useState(false);
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const selectedWorkspace = workspaces.find((item) => item.id === workspaceId) ?? null;

  const loadWorkspaces = useCallback(async () => {
    setLoadingWorkspaces(true);
    setError("");
    try {
      const response = await fetch("/api/workspaces", {
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      const payload: unknown = await response.json();
      if (response.status === 401) {
        setAuthenticated(false);
        setWorkspaces([]);
        setWorkspaceId("");
        setMaps([]);
        return;
      }
      if (!response.ok || !payload || typeof payload !== "object" || !("data" in payload) || !Array.isArray(payload.data)) {
        throw new Error("Daftar workspace tidak dapat dimuat.");
      }
      const rows = payload.data.filter((item): item is Workspace =>
        Boolean(item) && typeof item === "object"
        && typeof (item as Workspace).id === "string"
        && typeof (item as Workspace).name === "string"
        && typeof (item as Workspace).slug === "string",
      );
      setAuthenticated(true);
      setWorkspaces(rows);
      const requestedId = new URLSearchParams(window.location.search).get("workspaceId");
      const nextId = rows.some((item) => item.id === requestedId)
        ? requestedId as string
        : rows.some((item) => item.id === workspaceId) ? workspaceId : "";
      setWorkspaceId(nextId);
      if (nextId) {
        setLoadingMaps(true);
        try {
          setMaps(await persistence.listMaps(nextId));
        } catch (cause) {
          setError(cause instanceof GraphPersistenceError ? cause.message : "Daftar mind map tidak dapat dimuat.");
          setMaps([]);
        } finally {
          setLoadingMaps(false);
        }
      } else {
        setMaps([]);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Workspace tidak dapat dimuat.");
    } finally {
      setLoadingWorkspaces(false);
    }
  }, [workspaceId]);

  const loadMaps = useCallback(async (nextWorkspaceId: string) => {
    setLoadingMaps(true);
    setError("");
    try {
      const rows = await persistence.listMaps(nextWorkspaceId);
      setMaps(rows);
    } catch (cause) {
      setError(cause instanceof GraphPersistenceError ? cause.message : "Daftar mind map tidak dapat dimuat.");
      setMaps([]);
    } finally {
      setLoadingMaps(false);
    }
  }, []);

  async function chooseWorkspace(nextId: string) {
    setWorkspaceId(nextId);
    setMaps([]);
    setMessage("");
    if (nextId) await loadMaps(nextId);
  }

  async function openMap(mapId: string) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const document = await persistence.loadMap(mapId);
      onOpenMap(document);
      setMessage(`“${document.title}” berhasil dibuka dari cloud.`);
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof GraphPersistenceError ? cause.message : "Mind map tidak dapat dibuka.");
    } finally {
      setBusy(false);
    }
  }

  async function createCloudMap() {
    if (!graph) {
      setError("Draft saat ini belum valid sebagai graph canonical. Periksa judul dan struktur topik sebelum membuat mind map cloud.");
      return;
    }
    if (!workspaceId) {
      setError("Pilih workspace terlebih dahulu.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const created = await persistence.createMap({
        workspaceId,
        title,
        graph,
        requestId: requestId("create-map"),
      });
      const document = await persistence.loadMap(created.map_id);
      onMapCreated(document);
      await loadMaps(workspaceId);
      setMessage("Mind map cloud berhasil dibuat.");
    } catch (cause) {
      setError(cause instanceof GraphPersistenceError ? cause.message : "Mind map cloud tidak dapat dibuat.");
    } finally {
      setBusy(false);
    }
  }

  async function saveCloudMap() {
    if (!graph) {
      setError("Draft saat ini belum valid sebagai graph canonical. Draft lokal tetap dipertahankan.");
      return;
    }
    if (!activeMap || activeMap.workspaceId !== workspaceId) {
      setError("Buka mind map cloud pada workspace yang dipilih sebelum menyimpan.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const saved = await persistence.saveMap({
        mapId: activeMap.id,
        expectedRevision: activeMap.revision,
        graph,
        note: "Penyimpanan manual dari editor",
        requestId: requestId("save-map"),
      });
      onMapSaved(saved.revision);
      setMessage(`Tersimpan di cloud sebagai revisi ${saved.revision}.`);
      await loadMaps(workspaceId);
    } catch (cause) {
      if (cause instanceof GraphPersistenceError && cause.code === "REVISION_CONFLICT") {
        setError("Konflik revisi: versi cloud telah berubah. Draft lokal tetap dipertahankan. Muat ulang mind map cloud untuk membandingkan versi terbaru sebelum menyimpan kembali.");
      } else {
        setError(cause instanceof GraphPersistenceError ? cause.message : "Mind map tidak dapat disimpan ke cloud.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function loadRevisionHistory() {
    if (!activeMap) return;
    setLoadingRevisions(true);
    setError("");
    try {
      const rows = await persistence.listRevisions(activeMap.id, 30);
      setRevisions(rows);
      setHistoryOpen(true);
    } catch (cause) {
      setError(cause instanceof GraphPersistenceError ? cause.message : "Riwayat revisi tidak dapat dimuat.");
    } finally {
      setLoadingRevisions(false);
    }
  }

  async function restoreRevision(sourceRevision: number) {
    if (!activeMap) return;
    if (!window.confirm(`Pulihkan revisi ${sourceRevision}? Revisi saat ini tidak dihapus; hasil pemulihan akan menjadi revisi baru.`)) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await persistence.restoreRevision({
        mapId: activeMap.id,
        sourceRevision,
        expectedRevision: activeMap.revision,
        requestId: requestId("restore-map"),
      });
      const restored = await persistence.loadMap(activeMap.id);
      onOpenMap(restored);
      await loadMaps(workspaceId);
      const rows = await persistence.listRevisions(activeMap.id, 30);
      setRevisions(rows);
      setHistoryOpen(true);
      setMessage(`Revisi ${sourceRevision} dipulihkan sebagai revisi ${restored.revision}. Riwayat sebelumnya tetap tersimpan.`);
    } catch (cause) {
      if (cause instanceof GraphPersistenceError && cause.code === "REVISION_CONFLICT") {
        setError("Pemulihan dibatalkan karena revisi cloud berubah. Muat ulang mind map terbaru sebelum mencoba lagi.");
      } else {
        setError(cause instanceof GraphPersistenceError ? cause.message : "Revisi tidak dapat dipulihkan.");
      }
    } finally {
      setBusy(false);
    }
  }

  const loadWorkspacesRef = useRef(loadWorkspaces);

  useEffect(() => {
    loadWorkspacesRef.current = loadWorkspaces;
  }, [loadWorkspaces]);

  useEffect(() => {
    const requestedWorkspaceId = new URLSearchParams(window.location.search).get("workspaceId");
    if (!requestedWorkspaceId) return;
    const timer = window.setTimeout(() => {
      setOpen(true);
      void loadWorkspacesRef.current();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      const first = dialogRef.current?.querySelector<HTMLElement>(
        'button:not(:disabled), select:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled)',
      );
      first?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  const closeDialog = useCallback(() => {
    setOpen(false);
    window.setTimeout(() => triggerRef.current?.focus(), 0);
  }, []);

  const handleDialogKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeDialog();
      return;
    }
    if (event.key !== "Tab" || !dialogRef.current) return;
    const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
      'button:not(:disabled), select:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled)',
    )).filter((element) => element.getAttribute("aria-hidden") !== "true");
    if (focusable.length === 0) {
      event.preventDefault();
      dialogRef.current.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }, [closeDialog]);

  const isActiveInWorkspace = Boolean(activeMap && activeMap.workspaceId === workspaceId);

  return (
    <div className={styles.root}>
      <button
        id="workspace-picker-trigger"
        ref={triggerRef}
        type="button"
        className={styles.trigger}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          const nextOpen = !open;
          setOpen(nextOpen);
          setError("");
          setMessage("");
          if (nextOpen && authenticated === null) void loadWorkspaces();
        }}
      >
        <span className={styles.avatar}><FolderOpen size={16} aria-hidden="true" /></span>
        <span className={styles.workspaceCopy}>
          <strong>{selectedWorkspace?.name ?? "Pilih workspace"}</strong>
          <small>{selectedWorkspace ? "Workspace cloud" : "Pilih ruang kerja cloud"}</small>
        </span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>

      {open ? (
        <div className={styles.popover} ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="workspace-dialog-title" aria-describedby="workspace-dialog-description" tabIndex={-1} onKeyDown={handleDialogKeyDown}>
          <div className={styles.popoverHeader}>
            <div><strong id="workspace-dialog-title">Workspace cloud</strong><small id="workspace-dialog-description">Pilih workspace untuk melihat mind map.</small></div>
            <div className={styles.headerActions}>
            <button type="button" className={styles.refresh} onClick={() => void loadWorkspaces()} disabled={loadingWorkspaces || busy} aria-label="Muat ulang workspace">
              {loadingWorkspaces ? <LoaderCircle size={15} className={styles.spin} /> : <RefreshCw size={15} />}
            </button>
            <button type="button" className={styles.closeDialog} onClick={closeDialog} aria-label="Tutup pemilih workspace"><X size={15} /></button>
            </div>
          </div>

          {loadingWorkspaces ? <p className={styles.state}>Memuat workspace…</p> : null}
          {authenticated === false ? (
            <div className={styles.state}>
              <p>Masuk untuk mengakses workspace cloud. Draft lokal tetap aman di perangkat ini.</p>
              <Link href="/login" className={styles.action}>Masuk ke akun</Link>
            </div>
          ) : null}
          {authenticated && workspaces.length === 0 && !loadingWorkspaces ? (
            <div className={styles.state}>
              <p>Belum ada workspace yang dapat diakses.</p>
              <Link href="/dashboard" className={styles.action}>Buat workspace</Link>
            </div>
          ) : null}

          {authenticated && workspaces.length > 0 ? (
            <>
              <label className={styles.label} htmlFor="cloud-workspace-select">Workspace</label>
              <select id="cloud-workspace-select" className={styles.select} value={workspaceId} onChange={(event) => void chooseWorkspace(event.target.value)}>
                <option value="">Pilih workspace…</option>
                {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
              </select>
              {workspaceId ? (
                <section className={styles.mapSection} aria-label="Mind map dalam workspace">
                  <div className={styles.mapHeading}><strong>Mind map</strong><span>{maps.length}</span></div>
                  {loadingMaps ? <p className={styles.state}>Memuat mind map…</p> : maps.length === 0 ? <p className={styles.state}>Belum ada mind map di workspace ini.</p> : (
                    <div className={styles.mapList}>
                      {maps.map((map) => (
                        <button type="button" key={map.id} className={styles.mapItem} onClick={() => void openMap(map.id)} disabled={busy}>
                          <span><FolderOpen size={14} /></span>
                          <span className={styles.mapText}><strong>{map.title}</strong><small>Revisi {map.revision}</small></span>
                        </button>
                      ))}
                    </div>
                  )}
                  <button type="button" className={styles.action} onClick={() => void createCloudMap()} disabled={busy}>
                    {busy ? <LoaderCircle size={15} className={styles.spin} /> : <FilePlus2 size={15} />}
                    Simpan draft ini sebagai mind map cloud
                  </button>
                  {isActiveInWorkspace ? (
                    <>
                      <button type="button" className={styles.secondaryAction} onClick={() => void saveCloudMap()} disabled={busy}>
                        {busy ? <LoaderCircle size={15} className={styles.spin} /> : <Save size={15} />}
                        Simpan perubahan ke cloud
                      </button>
                      <button type="button" className={styles.secondaryAction} onClick={() => void loadRevisionHistory()} disabled={busy || loadingRevisions}>
                        {loadingRevisions ? <LoaderCircle size={15} className={styles.spin} /> : <History size={15} />}
                        Riwayat revisi
                      </button>
                    </>
                  ) : null}
                  {historyOpen && isActiveInWorkspace ? (
                    <div className={styles.historyPanel} aria-label="Riwayat revisi mind map">
                      <div className={styles.mapHeading}><strong>Riwayat revisi</strong><button type="button" className={styles.historyClose} onClick={() => setHistoryOpen(false)}>Tutup</button></div>
                      {revisions.length === 0 ? <p className={styles.state}>Belum ada riwayat revisi.</p> : revisions.map((item) => (
                        <div className={styles.revisionItem} key={item.revision}>
                          <div><strong>Revisi {item.revision}</strong><small>{new Date(item.created_at).toLocaleString("id-ID")} · {item.note || "Tanpa catatan"}</small></div>
                          {item.revision === activeMap?.revision ? <span className={styles.currentRevision}>Aktif</span> : (
                            <button type="button" className={styles.restoreButton} onClick={() => void restoreRevision(item.revision)} disabled={busy} aria-label={`Pulihkan revisi ${item.revision}`}><RotateCcw size={13} /> Pulihkan</button>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </section>
              ) : null}
            </>
          ) : null}

          {error ? <p className={styles.error} role="alert">{error}</p> : null}
          {message ? <p className={styles.message} role="status">{message}</p> : null}
          {activeMap ? <button type="button" className={styles.secondaryAction} onClick={() => { onUseLocalDraft(); setOpen(false); setMessage(""); setError(""); }}>Kembali ke draft lokal perangkat ini</button> : null}
          <div className={styles.footer}><Link href="/dashboard">Kelola workspace</Link><span>Draft lokal dan draft kerja cloud disimpan terpisah.</span></div>
        </div>
      ) : null}
    </div>
  );
}
