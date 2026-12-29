import type { ReactNode } from "react";
import { WorkspaceShell } from "@/app/components/layout/workspace-shell";

export default function TemplatesLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <WorkspaceShell
      activeSection="templates"
      title="Template Library"
      description="Kerangka mind map siap pakai untuk memulai pekerjaan lebih cepat."
    >
      {children}
    </WorkspaceShell>
  );
}
