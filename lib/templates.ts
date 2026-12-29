import { assertCanonicalGraph, type CanonicalGraph } from "@/lib/domain/graph-commands";

export type MindMapTemplate = {
  id: string;
  name: string;
  category: string;
  description: string;
  recommendedFor: string;
  graph: CanonicalGraph;
};

function topic(
  id: string,
  parentId: string | null,
  label: string,
  x: number,
  y: number,
  notes?: string,
): CanonicalGraph["nodes"][number] {
  return {
    id,
    parentId,
    position: { x, y },
    data: { label, ...(notes ? { notes } : {}) },
  };
}

const templates: MindMapTemplate[] = [
  {
    id: "project-planning",
    name: "Perencanaan Proyek",
    category: "Produktivitas",
    description: "Susun tujuan, ruang lingkup, tahapan, risiko, dan indikator keberhasilan proyek.",
    recommendedFor: "Project manager, tim produk, dan pengelola program.",
    graph: {
      version: 1,
      title: "Perencanaan Proyek",
      nodes: [
        topic("root", null, "Perencanaan Proyek", 420, 260),
        topic("objectives", "root", "Tujuan & hasil", 110, 80),
        topic("scope", "root", "Ruang lingkup", 110, 230),
        topic("milestones", "root", "Tahapan & milestone", 110, 390),
        topic("resources", "root", "Sumber daya", 730, 80),
        topic("risks", "root", "Risiko & mitigasi", 730, 230),
        topic("metrics", "root", "Indikator keberhasilan", 730, 390),
        topic("outcomes", "objectives", "Hasil yang diharapkan", -150, 0),
        topic("deliverables", "scope", "Deliverables", -150, 0),
        topic("dependencies", "milestones", "Ketergantungan", -150, 0),
      ],
      edges: [],
    },
  },
  {
    id: "study-notes",
    name: "Catatan Belajar",
    category: "Pendidikan",
    description: "Petakan konsep utama, definisi, contoh, pertanyaan, dan rangkuman materi.",
    recommendedFor: "Pelajar, mahasiswa, pengajar, dan pembelajar mandiri.",
    graph: {
      version: 1,
      title: "Catatan Belajar",
      nodes: [
        topic("root", null, "Topik Pembelajaran", 420, 250),
        topic("concepts", "root", "Konsep utama", 100, 70),
        topic("definitions", "root", "Definisi penting", 100, 220),
        topic("examples", "root", "Contoh penerapan", 100, 370),
        topic("questions", "root", "Pertanyaan", 740, 70),
        topic("summary", "root", "Rangkuman", 740, 220),
        topic("references", "root", "Referensi", 740, 370),
        topic("concept-a", "concepts", "Konsep 1", -150, 0),
        topic("concept-b", "concepts", "Konsep 2", -150, 90),
        topic("review", "questions", "Hal yang perlu ditinjau", 150, 0),
      ],
      edges: [],
    },
  },
  {
    id: "business-strategy",
    name: "Strategi Bisnis",
    category: "Bisnis",
    description: "Analisis pelanggan, proposisi nilai, operasi, pemasaran, keuangan, dan risiko.",
    recommendedFor: "Pemilik usaha, analis, dan tim pengembangan bisnis.",
    graph: {
      version: 1,
      title: "Strategi Bisnis",
      nodes: [
        topic("root", null, "Strategi Bisnis", 420, 250),
        topic("customer", "root", "Pelanggan & pasar", 100, 70),
        topic("value", "root", "Proposisi nilai", 100, 220),
        topic("operations", "root", "Operasional", 100, 370),
        topic("marketing", "root", "Pemasaran & penjualan", 740, 70),
        topic("finance", "root", "Keuangan", 740, 220),
        topic("risk", "root", "Risiko & kepatuhan", 740, 370),
        topic("segments", "customer", "Segmen pelanggan", -150, 0),
        topic("channels", "marketing", "Kanal distribusi", 150, 0),
        topic("targets", "finance", "Target & asumsi", 150, 0),
      ],
      edges: [],
    },
  },
  {
    id: "meeting-agenda",
    name: "Agenda Rapat",
    category: "Kolaborasi",
    description: "Atur tujuan rapat, agenda pembahasan, keputusan, tindak lanjut, dan penanggung jawab.",
    recommendedFor: "Pimpinan, sekretariat, dan tim lintas fungsi.",
    graph: {
      version: 1,
      title: "Agenda Rapat",
      nodes: [
        topic("root", null, "Agenda Rapat", 420, 250),
        topic("purpose", "root", "Tujuan rapat", 110, 80),
        topic("agenda", "root", "Agenda pembahasan", 110, 230),
        topic("decisions", "root", "Keputusan", 110, 380),
        topic("actions", "root", "Tindak lanjut", 730, 80),
        topic("owners", "root", "Penanggung jawab", 730, 230),
        topic("deadline", "root", "Tenggat waktu", 730, 380),
        topic("topic-one", "agenda", "Topik 1", -150, 0),
        topic("topic-two", "agenda", "Topik 2", -150, 90),
        topic("open-items", "actions", "Pekerjaan terbuka", 150, 0),
      ],
      edges: [],
    },
  },
];

for (const item of templates) assertCanonicalGraph(item.graph);

export function listMindMapTemplates(): MindMapTemplate[] {
  return templates;
}

export function getMindMapTemplate(id: string): MindMapTemplate | null {
  return templates.find((item) => item.id === id) ?? null;
}
