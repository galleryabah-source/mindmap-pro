import type { ReactNode } from "react";
import { WorkspaceShell } from "@/app/components/layout/workspace-shell";

export default function AIStudioLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <WorkspaceShell
      activeSection="ai-studio"
      title="AI Knowledge Studio"
      description="Validasi, tinjau, dan siapkan draft pengetahuan sebelum masuk ke editor."
    >
      {children}
    </WorkspaceShell>
  );
}
