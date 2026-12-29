import type { ReactNode } from "react";
import { WorkspaceShell } from "@/app/components/layout/workspace-shell";

export default function SettingsLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <WorkspaceShell
      activeSection="settings"
      title="Pengaturan"
      description="Atur preferensi tampilan editor pada browser ini."
    >
      {children}
    </WorkspaceShell>
  );
}
