import Link from "next/link";
import { ArrowDownToLine, ArrowRight, BookOpen, BriefcaseBusiness, ClipboardList, Lightbulb, Network } from "lucide-react";
import { listMindMapTemplates } from "@/lib/templates";
import styles from "./templates.module.css";

const icons = [BriefcaseBusiness, BookOpen, Lightbulb, ClipboardList];

export default function TemplatesPage() {
  const templates = listMindMapTemplates();

  return (
    <main className={styles.page}>
      <section className={styles.intro} aria-labelledby="templates-title">
        <div>
          <span className={styles.eyebrow}>LIBRARY / TEMPLATE</span>
          <h2 id="templates-title">Mulai dari struktur yang sudah siap.</h2>
          <p>Pilih kerangka mind map, unduh dokumen kanonis, lalu impor ke editor. Template tidak mengubah draft lokal atau data cloud secara otomatis.</p>
        </div>
        <div className={styles.introIcon} aria-hidden="true"><Network size={30} /></div>
      </section>

      <section className={styles.grid} aria-label="Daftar template mind map">
        {templates.map((template, index) => {
          const Icon = icons[index % icons.length];
          return (
            <article className={styles.card} key={template.id}>
              <div className={styles.cardTop}>
                <span className={styles.icon}><Icon size={20} aria-hidden="true" /></span>
                <span className={styles.category}>{template.category}</span>
              </div>
              <h3>{template.name}</h3>
              <p>{template.description}</p>
              <div className={styles.meta}>
                <span>{template.graph.nodes.length} topik awal</span>
                <span>{template.graph.edges.length} cross-link</span>
              </div>
              <div className={styles.recommended}>
                <strong>Cocok untuk</strong>
                <span>{template.recommendedFor}</span>
              </div>
              <a className={styles.download} href={`/api/templates/${template.id}`}>
                <ArrowDownToLine size={16} aria-hidden="true" /> Unduh template JSON
              </a>
            </article>
          );
        })}
      </section>

      <section className={styles.howTo} aria-labelledby="how-title">
        <div className={styles.howIcon}><Lightbulb size={19} aria-hidden="true" /></div>
        <div>
          <h3 id="how-title">Cara menggunakan template</h3>
          <ol>
            <li>Unduh template yang sesuai kebutuhan.</li>
            <li>Buka Mind Map Editor.</li>
            <li>Pilih menu <strong>Impor</strong>, lalu pilih file JSON yang diunduh.</li>
            <li>Periksa struktur dan lanjutkan penyuntingan. Draft lokal yang ada akan masuk ke riwayat undo editor; tetap simpan ekspor cadangan bila diperlukan.</li>
          </ol>
        </div>
      </section>

      <div className={styles.footer}>
        <Link href="/"><ArrowRight size={15} aria-hidden="true" /> Buka Mind Map Editor</Link>
        <span>Template menggunakan format dokumen MindMap Pro v2 dan divalidasi sebelum disediakan.</span>
      </div>
    </main>
  );
}
