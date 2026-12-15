import type { SVGProps } from "react";

export function GrottoMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
      <path fillRule="evenodd" d="M2 27 12 5h8l10 22H2Zm9-4 5-12 5 12h-4v-5l-2 5h-4Z" />
    </svg>
  );
}
