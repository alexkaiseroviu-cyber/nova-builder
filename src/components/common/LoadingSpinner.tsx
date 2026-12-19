import { Loader2 } from "lucide-react";

interface LoadingSpinnerProps {
  label?: string;
}

export function LoadingSpinner({ label = "Loading..." }: LoadingSpinnerProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col items-center justify-center gap-3 py-16 text-slate-400"
    >
      <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
      <span className="text-sm">{label}</span>
    </div>
  );
}
