"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowDownToLine, CheckCircle2, FileText, LoaderCircle, ShieldCheck, Sparkles, Upload, WandSparkles } from "lucide-react";
import {
  knowledgeDraftToCanonicalGraph,
  validateKnowledgeDraft,
  type KnowledgeDraft,
} from "@/lib/domain/ai-knowledge-draft";
import type { CanonicalGraph } from "@/lib/domain/graph-commands";
import type { SourcePageSpan } from "@/lib/domain/source-page-map";
import { extractScannedPdfInBrowser } from "@/lib/client/ai-pdf-ocr";
import { AI_EDITOR_HANDOFF_KEY, createAIEditorHandoff } from "@/lib/domain/ai-editor-handoff";
import styles from "./ai-studio.module.css";

const EXAMPLE_SOURCE = "Strategi organisasi dimulai dari tujuan yang terukur. Risiko dipantau secara berkala.";
const EXAMPLE_QUOTE = "tujuan yang terukur";
const EXAMPLE_START = EXAMPLE_SOURCE.indexOf(EXAMPLE_QUOTE);

const EXAMPLE_DRAFT = {
  title: "Strategi Organisasi",
  topics: [{
    draftId: "tujuan",
    parentDraftId: null,
    label: "Tujuan terukur",
    explanation: "Tujuan organisasi perlu dirumuskan secara terukur.",
    sourceReferences: [{
      start: EXAMPLE_START,
      end: EXAMPLE_START + EXAMPLE_QUOTE.length,
      quote: EXAMPLE_QUOTE,
      section: "Teks sumber",
    }],
  }],
  edges: [],
  warnings: ["Contoh draft untuk menguji validasi; bukan hasil AI."],
  provenance: { sourceId: "contoh-lokal", extractionMethod: "manual" },
};

type ValidatedPreview = { draft: KnowledgeDraft; graph: CanonicalGraph };
type WorkspaceOption = { id: string; name: string };
type GenerationResponse = { data?: { draft?: unknown; usage?: { model?: string; promptTokens?: number | null; completionTokens?: number | null } }; error?: { message?: string } };
type SourceDocumentResponse = { data?: { text?: string; metadata?: { fileName: string; mediaType: string; byteSize: number; characterCount: number; pageCount?: number; sha256?: string; extractionMethod: "text" | "pdf-text" | "ocr"; averageConfidence?: number; lowConfidencePages?: number[]; confidenceSource?: string }; pageSpans?: SourcePageSpan[]; provenanceToken?: string }; error?: { code?: string; message?: string } };

export function AIStudioPanel() {
  const router = useRouter();
  const [sourceText, setSourceText] = useState("");
  const [draftJson, setDraftJson] = useState("");
  const [preview, setPreview] = useState<ValidatedPreview | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [workspaces, setWorkspaces] = useState<WorkspaceOption[]>([]);
  const [workspaceId, setWorkspaceId] = useState("");
  const [providerEnabled, setProviderEnabled] = useState(false);
  const [providerChecked, setProviderChecked] = useState(false);
  const [aiMaxSourceCharacters, setAiMaxSourceCharacters] = useState(50000);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isExtracting, setIsExtracting] = useState(false);
  const [sourceExtractionMethod, setSourceExtractionMethod] = useState<"text" | "pdf-text" | "ocr" | "manual">("manual");
  const [sourcePageSpans, setSourcePageSpans] = useState<SourcePageSpan[] | null>(null);
  const [sourceProvenanceToken, setSourceProvenanceToken] = useState<string | null>(null);
  const [ocrReviewAcknowledged, setOcrReviewAcknowledged] = useState(false);
  const [sourceDocument, setSourceDocument] = useState<NonNullable<SourceDocumentResponse["data"]>["metadata"] | null>(null);
  const sourceTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    let active = true;
    async function loadAIWorkspaceContext() {
      try {
        const [workspaceResponse, statusResponse] = await Promise.all([
          fetch("/api/workspaces", { cache: "no-store" }),
          fetch("/api/ai/knowledge-draft", { cache: "no-store" }),
        ]);
        const workspacePayload = await workspaceResponse.json() as { data?: WorkspaceOption[] };
        const statusPayload = await statusResponse.json() as { data?: { enabled?: boolean; limits?: { maxSourceCharacters?: number } } };
        if (!active) return;
        const available = Array.isArray(workspacePayload.data) ? workspacePayload.data : [];
        setWorkspaces(available);
        setWorkspaceId(available[0]?.id ?? "");
        setProviderEnabled(statusPayload.data?.enabled === true);
        if (typeof statusPayload.data?.limits?.maxSourceCharacters === "number") {
          setAiMaxSourceCharacters(statusPayload.data.limits.maxSourceCharacters);
        }
      } catch {
        if (active) setError("Status AI atau daftar workspace tidak dapat dimuat. Periksa sesi dan koneksi aplikasi.");
      } finally {
        if (active) setProviderChecked(true);
      }
    }
    void loadAIWorkspaceContext();
    return () => { active = false; };
  }, []);

  const sourceStats = useMemo(() => ({
    characters: sourceText.length,
    words: sourceText.trim() ? sourceText.trim().split(/\s+/).length : 0,
  }), [sourceText]);

  function loadExample() {
    setSourceText(EXAMPLE_SOURCE);
    setSourceExtractionMethod("manual");
    setSourceDocument(null);
    setSourcePageSpans(null);
    setSourceProvenanceToken(null);
    setDraftJson(JSON.stringify(EXAMPLE_DRAFT, null, 2));
    setPreview(null);
    setError("");
    setNotice("Contoh dimuat. Jalankan validasi untuk melihat pratinjau.");
  }

  function focusSourceReference(reference: KnowledgeDraft["topics"][number]["sourceReferences"][number]) {
    const textarea = sourceTextareaRef.current;
    if (!textarea) return;
    textarea.focus();
    textarea.setSelectionRange(reference.start, reference.end);
    setNotice("Kutipan sumber dipilih pada posisi aslinya. Pastikan konteks sebelum menyetujui draft.");
  }

  function validateDraft() {
    setError("");
    setNotice("");
    setPreview(null);
    try {
      const parsed: unknown = JSON.parse(draftJson);
      const draft = validateKnowledgeDraft(parsed, sourceText, sourcePageSpans ?? undefined);
      const graph = knowledgeDraftToCanonicalGraph(draft);
      setPreview({ draft, graph });
      setNotice("Validasi berhasil. Periksa sumber, peringatan, dan struktur sebelum mengunduh.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Draft tidak dapat divalidasi.");
    }
  }

  async function importSourceDocument(file: File) {
    setIsExtracting(true);
    setError("");
    setNotice("");
    setPreview(null);
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("workspaceId", workspaceId);
      const response = await fetch("/api/ai/source-document", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: form,
      });
      const payload = await response.json() as SourceDocumentResponse;

      if (!response.ok && payload.error?.code === "PDF_NO_TEXT"
        && file.name.toLowerCase().endsWith(".pdf") && file.type === "application/pdf") {
        setNotice("PDF tidak memiliki lapisan teks. Menjalankan OCR Bahasa Indonesia secara lokal di browser...");
        const ocr = await extractScannedPdfInBrowser(file, (progress) => {
          const pageText = progress.page > 0
            ? `Halaman ${progress.page}/${progress.totalPages}`
            : progress.status;
          setNotice(`OCR lokal: ${pageText} — ${Math.round(progress.progress * 100)}%`);
        });
        const provenanceResponse = await fetch("/api/ai/source-document/ocr-provenance", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": crypto.randomUUID(),
          },
          body: JSON.stringify({
            workspaceId,
            fileName: ocr.metadata.fileName,
            fileByteSize: ocr.metadata.byteSize,
            sourceText: ocr.text,
            pageSpans: ocr.pageSpans,
          }),
        });
        const provenancePayload = await provenanceResponse.json() as SourceDocumentResponse;
        if (!provenanceResponse.ok || typeof provenancePayload.data?.text !== "string"
          || !provenancePayload.data.metadata || !provenancePayload.data.provenanceToken) {
          throw new Error(provenancePayload.error?.message ?? "Provenance hasil OCR tidak dapat diverifikasi.");
        }
        setSourceText(provenancePayload.data.text);
        setSourceExtractionMethod("ocr");
        setSourceDocument(provenancePayload.data.metadata);
        setSourcePageSpans(provenancePayload.data.pageSpans ?? null);
        setSourceProvenanceToken(provenancePayload.data.provenanceToken);
        setOcrReviewAcknowledged(false);
        setDraftJson("");
        const lowConfidence = ocr.metadata.lowConfidencePages.length
          ? ` Halaman dengan confidence di bawah 75: ${ocr.metadata.lowConfidencePages.join(", ")}.`
          : "";
        setNotice(
          `OCR Bahasa Indonesia selesai di browser. Rata-rata confidence ${ocr.metadata.averageConfidence}/100.${lowConfidence} Confidence hanya indikator mesin, bukan verifikasi kebenaran; periksa dan koreksi teks sebelum Generate. File PDF tidak dikirim ke layanan OCR eksternal.`,
        );
        return;
      }

      if (!response.ok || typeof payload.data?.text !== "string" || !payload.data.metadata) {
        throw new Error(payload.error?.message ?? "Dokumen tidak dapat diekstrak.");
      }
      setSourceText(payload.data.text);
      setSourceExtractionMethod(payload.data.metadata.extractionMethod);
      setSourceDocument(payload.data.metadata);
      setSourcePageSpans(payload.data.pageSpans ?? null);
      setSourceProvenanceToken(payload.data.provenanceToken ?? null);
      setDraftJson("");
      setNotice(payload.data.metadata.extractionMethod === "pdf-text"
        ? `PDF ${payload.data.metadata.fileName} berhasil diekstrak per halaman (${payload.data.metadata.pageCount ?? 0} halaman). Nomor halaman ditandatangani server untuk menjaga integritas kutipan. Konten tidak disimpan ke server.`
        : `Dokumen ${payload.data.metadata.fileName} berhasil diekstrak sebagai teks UTF-8. Konten tidak disimpan ke server.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Dokumen tidak dapat diekstrak.");
    } finally {
      setIsExtracting(false);
    }
  }

  async function generateWithAI() {
    if (!providerEnabled || !workspaceId || !sourceText.trim() || isGenerating) return;
    if (sourceExtractionMethod === "ocr" && !ocrReviewAcknowledged) {
      setError("Periksa dan koreksi teks OCR serta kutipan halaman, lalu centang konfirmasi sebelum Generate.");
      return;
    }
    setIsGenerating(true);
    setError("");
    setNotice("");
    setPreview(null);
    try {
      const response = await fetch("/api/ai/knowledge-draft", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          workspaceId,
          sourceText,
          extractionMethod: sourceExtractionMethod,
          ...(sourceProvenanceToken ? { sourceProvenanceToken } : {}),
        }),
      });
      const payload = await response.json() as GenerationResponse;
      if (!response.ok || !payload.data?.draft) {
        throw new Error(payload.error?.message ?? "Generasi AI tidak dapat diselesaikan.");
      }
      const draft = validateKnowledgeDraft(payload.data.draft, sourceText, sourcePageSpans ?? undefined);
      const graph = knowledgeDraftToCanonicalGraph(draft);
      setDraftJson(JSON.stringify(draft, null, 2));
      setPreview({ draft, graph });
      const usage = payload.data.usage;
      setNotice(
        `Draft AI berhasil dibuat dan lolos validasi lokal. Model: ${usage?.model ?? "tidak diketahui"}; token input/output: ${usage?.promptTokens ?? "—"}/${usage?.completionTokens ?? "—"}. Periksa seluruh isi dan kutipan sebelum menerima.`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Generasi AI tidak dapat diselesaikan.");
    } finally {
      setIsGenerating(false);
    }
  }

  function openInEditor() {
    if (!preview) return;
    try {
      const handoff = createAIEditorHandoff(preview.graph);
      window.sessionStorage.setItem(AI_EDITOR_HANDOFF_KEY, JSON.stringify(handoff));
      router.push("/");
    } catch {
      setError("Draft tidak dapat diteruskan ke editor. Unduh JSON sebagai cadangan.");
    }
  }

  function acceptAndDownload() {
    if (!preview) return;
    const document = {
      format: "mindmap-pro",
      version: 2,
      graph: preview.graph,
    };
    const blob = new Blob([JSON.stringify(document, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const anchor = window.document.createElement("a");
    anchor.href = url;
    anchor.download = "mindmap-pro-ai-draft.json";
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice("Dokumen kanonis berhasil disiapkan untuk diunduh. Impor ke editor setelah pemeriksaan akhir.");
  }

  return (
    <div className={styles.page}>
      <section className={styles.statusCard} aria-labelledby="ai-status-title">
        <div className={styles.statusIcon}><Sparkles size={21} aria-hidden="true" /></div>
        <div className={styles.statusCopy}>
          <span className={styles.eyebrow}>AI PIPELINE / PROVIDER STATUS</span>
          <h2 id="ai-status-title">Validasi dan review draft sudah tersedia</h2>
          <p>{providerEnabled ? "Provider AI terkonfigurasi. Generasi hanya berjalan setelah Anda memilih workspace dan menekan tombol Generate." : providerChecked ? "Provider AI belum diaktifkan. Validasi draft JSON manual tetap dapat digunakan." : "Memeriksa konfigurasi provider dan workspace..."}</p>
        </div>
        <span className={styles.statusPill}>{providerEnabled ? "Provider siap" : "Provider belum aktif"}</span>
      </section>

      <section className={styles.aiControls} aria-label="Konfigurasi generasi AI">
        <div className={styles.workspacePicker}>
          <label htmlFor="ai-workspace">Workspace tujuan</label>
          <select id="ai-workspace" value={workspaceId} onChange={(event) => {
            const nextWorkspaceId = event.target.value;
            setWorkspaceId(nextWorkspaceId);
            if (sourceExtractionMethod === "pdf-text" || sourceExtractionMethod === "ocr") {
              setSourceExtractionMethod("manual");
              setSourceDocument(null);
              setSourcePageSpans(null);
              setSourceProvenanceToken(null);
              setOcrReviewAcknowledged(false);
            }
          }} disabled={!workspaces.length || isGenerating}>
            {workspaces.length ? workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
            )) : <option value="">Tidak ada workspace tersedia</option>}
          </select>
        </div>
        <div className={styles.generationAction}>
          <button className={styles.generateButton} type="button" onClick={generateWithAI} disabled={!providerEnabled || !workspaceId || !sourceText.trim() || sourceText.length > aiMaxSourceCharacters || isGenerating || isExtracting || (sourceExtractionMethod === "ocr" && !ocrReviewAcknowledged)}>
            {isGenerating ? <LoaderCircle size={16} className={styles.spinner} aria-hidden="true" /> : <WandSparkles size={16} aria-hidden="true" />}
            {isGenerating ? "Menyusun draft..." : "Generate dengan AI"}
          </button>
          <span>{providerEnabled ? `Maksimal 2 generasi per hari; teks sumber maksimal ${aiMaxSourceCharacters.toLocaleString("id-ID")} karakter per permintaan.` : "Generasi dinonaktifkan sampai administrator mengaktifkan provider."}</span>
        </div>
      </section>

      <section className={styles.guardrails} aria-label="Kontrol keamanan">
        <div><ShieldCheck size={17} aria-hidden="true" /><span>Referensi kutipan dicocokkan dengan offset teks sumber.</span></div>
        <div><FileText size={17} aria-hidden="true" /><span>Draft invalid ditolak seluruhnya, tanpa perubahan parsial.</span></div>
        <div><CheckCircle2 size={17} aria-hidden="true" /><span>Persetujuan dan impor tetap tindakan eksplisit pengguna.</span></div>
      </section>

      <section className={styles.workspace} aria-label="Input sumber dan draft">
        <div className={styles.panel}>
          <div className={styles.panelHeading}>
            <div>
              <span className={styles.step}>01 / SOURCE</span>
              <h3>Teks sumber</h3>
              <p>Tempel teks hasil ekstraksi yang akan menjadi dasar referensi draft.</p>
            </div>
            <span className={styles.counter}>{sourceStats.characters.toLocaleString("id-ID")} karakter</span>
          </div>
          <div className={styles.documentImport}>
            <label className={styles.uploadButton}>
              {isExtracting ? <LoaderCircle size={15} className={styles.spinner} aria-hidden="true" /> : <Upload size={15} aria-hidden="true" />}
              {isExtracting ? "Mengekstrak..." : "Unggah dokumen"}
              <input
                type="file"
                accept=".pdf,application/pdf,.txt,.md,.markdown,.csv,.tsv,text/plain,text/markdown,text/csv,text/tab-separated-values"
                disabled={!workspaceId || isExtracting || isGenerating}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void importSourceDocument(file);
                  event.currentTarget.value = "";
                }}
              />
            </label>
            <span>PDF native (maks. 4 MB, 100 halaman); OCR scan lokal (maks. 5 halaman) · TXT · MD · CSV · TSV (maks. 1 MB) · kuota 10 dokumen/hari</span>
          </div>
          {sourceDocument ? (
            <div className={styles.documentMetadata}>
              <FileText size={14} aria-hidden="true" />
              <span>{sourceDocument.fileName} · {sourceDocument.byteSize.toLocaleString("id-ID")} byte{sourceDocument.pageCount ? ` · ${sourceDocument.pageCount} halaman` : ""}{sourceDocument.sha256 ? ` · SHA-256 ${sourceExtractionMethod === "ocr" ? "teks OCR " : ""}${sourceDocument.sha256.slice(0, 16)}…` : ""}{sourceDocument.averageConfidence !== undefined ? ` · OCR confidence ${sourceDocument.averageConfidence}/100` : ""}{sourceDocument.lowConfidencePages?.length ? ` · confidence rendah: hlm. ${sourceDocument.lowConfidencePages.join(", ")}` : ""}</span>
            </div>
          ) : null}
          {sourceExtractionMethod === "ocr" ? (
            <label className={styles.ocrReview}>
              <input
                type="checkbox"
                checked={ocrReviewAcknowledged}
                onChange={(event) => setOcrReviewAcknowledged(event.target.checked)}
              />
              <span>Saya sudah memeriksa dan mengoreksi teks OCR serta memastikan kutipan per halaman sesuai dokumen sumber.</span>
            </label>
          ) : null}
          <textarea
            ref={sourceTextareaRef}
            className={styles.textarea}
            value={sourceText}
            onChange={(event) => {
              setSourceText(event.target.value);
              setSourceExtractionMethod("manual");
              setSourceDocument(null);
              setSourcePageSpans(null);
              setSourceProvenanceToken(null);
              setOcrReviewAcknowledged(false);
              setPreview(null);
              setError("");
            }}
            maxLength={200000}
            rows={12}
            placeholder="Unggah PDF/TXT/MD/CSV/TSV atau tempel teks dokumen di sini. Maksimal 200.000 karakter."
            aria-label="Teks sumber"
          />
          <div className={styles.panelFooter}>
            <span>{sourceStats.words.toLocaleString("id-ID")} kata · metode sumber: {sourceExtractionMethod === "pdf-text" ? "ekstraksi teks PDF native" : sourceExtractionMethod === "ocr" ? "OCR Bahasa Indonesia di browser" : sourceExtractionMethod === "text" ? "ekstraksi file UTF-8" : "input manual"}; AI mengirim teks hanya setelah Generate.</span>
          </div>
        </div>

        <div className={styles.panel}>
          <div className={styles.panelHeading}>
            <div>
              <span className={styles.step}>02 / STRUCTURED DRAFT</span>
              <h3>Draft terstruktur</h3>
              <p>Masukkan JSON sesuai kontrak AI Knowledge Draft.</p>
            </div>
            <button className={styles.textButton} type="button" onClick={loadExample}>Muat contoh</button>
          </div>
          <textarea
            className={styles.textarea}
            value={draftJson}
            onChange={(event) => {
              setDraftJson(event.target.value);
              setPreview(null);
              setError("");
            }}
            rows={12}
            maxLength={300000}
            spellCheck={false}
            placeholder={`{
  "title": "Judul mind map",
  "topics": [],
  "edges": [],
  "warnings": [],
  "provenance": {
    "sourceId": "source-1",
    "extractionMethod": "text"
  }
}`}
            aria-label="JSON draft terstruktur"
          />
          <div className={styles.panelFooter}>
            <span>Topik maks. 200 · cross-link maks. 500 · kutipan harus cocok persis.</span>
          </div>
        </div>
      </section>

      <div className={styles.actions}>
        <button className={styles.validateButton} type="button" onClick={validateDraft} disabled={!sourceText.trim() || !draftJson.trim()}>
          <ShieldCheck size={16} aria-hidden="true" /> Validasi dan pratinjau
        </button>
        <button className={styles.acceptButton} type="button" onClick={openInEditor} disabled={!preview}>
          <Sparkles size={16} aria-hidden="true" /> Buka di editor
        </button>
        <button className={styles.acceptButton} type="button" onClick={acceptAndDownload} disabled={!preview}>
          <ArrowDownToLine size={16} aria-hidden="true" /> Terima dan unduh JSON
        </button>
      </div>

      {error ? <p className={styles.error} role="alert"><AlertCircle size={16} aria-hidden="true" /> {error}</p> : null}
      {notice ? <p className={styles.notice} role="status">{notice}</p> : null}

      {preview ? (
        <section className={styles.preview} aria-labelledby="preview-title">
          <div className={styles.previewHeading}>
            <div>
              <span className={styles.step}>03 / REVIEW GATE</span>
              <h3 id="preview-title">{preview.draft.title}</h3>
              <p>Dokumen belum disimpan ke cloud atau diterapkan ke editor.</p>
            </div>
            <span className={styles.validPill}><CheckCircle2 size={14} /> Lolos validasi</span>
          </div>
          <div className={styles.metrics}>
            <div><strong>{preview.draft.topics.length}</strong><span>Topik</span></div>
            <div><strong>{preview.draft.edges.length}</strong><span>Cross-link</span></div>
            <div><strong>{preview.draft.topics.reduce((sum, topic) => sum + topic.sourceReferences.length, 0)}</strong><span>Referensi sumber</span></div>
            <div><strong>{preview.draft.warnings.length}</strong><span>Peringatan</span></div>
          </div>
          <div className={styles.topicList}>
            {preview.draft.topics.map((topic) => (
              <article className={styles.topic} key={topic.draftId}>
                <div>
                  <strong>{topic.label}</strong>
                  <span>{topic.parentDraftId ? `Parent: ${preview.draft.topics.find((item) => item.draftId === topic.parentDraftId)?.label ?? topic.parentDraftId}` : "Cabang utama"}</span>
                  {topic.explanation ? <p>{topic.explanation}</p> : null}
                  <div className={styles.evidenceList}>
                    <strong>Bukti sumber</strong>
                    {topic.sourceReferences.map((reference) => (
                      <button
                        className={styles.evidenceButton}
                        key={`${reference.start}:${reference.end}`}
                        type="button"
                        onClick={() => focusSourceReference(reference)}
                        aria-label={`Pilih kutipan sumber untuk topik ${topic.label}`}
                      >
                        <span>{[reference.page ? `Halaman ${reference.page}` : null, reference.section].filter(Boolean).join(" · ") || "Lokasi sumber tidak ditentukan"}</span>
                        <q>{reference.quote}</q>
                        <small>Posisi karakter {reference.start}–{reference.end} · pilih untuk menyorot sumber</small>
                      </button>
                    ))}
                  </div>
                </div>
                <span className={styles.referenceCount}>{topic.sourceReferences.length} sumber</span>
              </article>
            ))}
          </div>
          {preview.draft.warnings.length ? (
            <div className={styles.warningList}>
              <strong>Catatan review</strong>
              <ul>{preview.draft.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
            </div>
          ) : null}
          <p className={styles.provenance}>Provenance: {preview.draft.provenance.sourceId} · metode {preview.draft.provenance.extractionMethod}{preview.draft.provenance.provider ? ` · ${preview.draft.provenance.provider}` : ""}{preview.draft.provenance.model ? ` / ${preview.draft.provenance.model}` : ""}</p>
        </section>
      ) : null}

      <section className={styles.boundary}>
        <h3>Privasi dan batas implementasi</h3>
        <p>Ketika Generate ditekan dan provider diaktifkan, teks sumber dikirim ke Vercel AI Gateway dan model yang dikonfigurasi. Jangan kirim data rahasia, kredensial, atau data pribadi yang tidak berwenang diproses. Teks sumber dan isi draft tidak disimpan dalam database; ledger hanya menyimpan metadata pemakaian, status, model, dan token. Unggah TXT/MD/CSV/TSV UTF-8 didukung tanpa penyimpanan file. PDF, DOCX, OCR, embedding, dan penyimpanan cloud draft belum diaktifkan.</p>
        <a href="https://github.com/galleryabah-source/mindmap-pro/blob/feat/ui-03k-text-document-ingestion/docs/AI_KNOWLEDGE_STUDIO.md" target="_blank" rel="noreferrer">Baca kontrak pipeline dan batas keamanan</a>
      </section>
    </div>
  );
}
