"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ChevronDown, Cloud, FilePlus2, FolderOpen, LoaderCircle, RefreshCw, Save } from "lucide-react";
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
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);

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

  useEffect(() => {
    const requestedWorkspaceId = new URLSearchParams(window.location.search).get("workspaceId");
    if (requestedWorkspaceId) setOpen(true);
  }, []);

  useEffect(() => {
    if (open && authenticated === null) void loadWorkspaces();
  }, [open, authenticated, loadWorkspaces]);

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

  const isActiveInWorkspace = Boolean(activeMap && activeMap.workspaceId === workspaceId);

  return (
    <div className={styles.root}>
      <button
        id="workspace-picker-trigger"
        type="button"
        className={styles.trigger}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen((value) => !value);
          setError("");
          setMessage("");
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
        <div className={styles.popover} role="dialog" aria-label="Pilih workspace dan mind map">
          <div className={styles.popoverHeader}>
            <div><strong>Workspace cloud</strong><small>Pilih workspace untuk melihat mind map.</small></div>
            <button type="button" className={styles.refresh} onClick={() => void loadWorkspaces()} disabled={loadingWorkspaces || busy} aria-label="Muat ulang workspace">
              {loadingWorkspaces ? <LoaderCircle size={15} className={styles.spin} /> : <RefreshCw size={15} />}
            </button>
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
                    <button type="button" className={styles.secondaryAction} onClick={() => void saveCloudMap()} disabled={busy}>
                      {busy ? <LoaderCircle size={15} className={styles.spin} /> : <Save size={15} />}
                      Simpan perubahan ke cloud
                    </button>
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
