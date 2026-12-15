import { GitBranchIcon } from "lucide-react";

export function SourceControlAppIcon(props: { readonly className?: string }) {
  return <GitBranchIcon aria-hidden="true" className={props.className} />;
}
