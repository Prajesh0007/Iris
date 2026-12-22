import type { ReactNode } from "react";

export default function WorkspaceMotion({
  children,
  enabled,
}: {
  children: ReactNode;
  enabled: boolean;
}) {
  return <div className={enabled ? "view-surface is-entering" : "view-surface"}>{children}</div>;
}
