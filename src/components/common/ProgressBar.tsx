// ─── ProgressBar ─────────────────────────────────────────────

interface ProgressBarProps {
  percent: number;
  message?: string;
}

export function ProgressBar({ percent, message }: ProgressBarProps) {
  const clamped = Math.max(0, Math.min(100, percent));

  return (
    <div className="space-y-1">
      <div className="h-1.5 w-full rounded bg-bg-secondary overflow-hidden">
        <div
          className="h-full rounded bg-accent transition-[width] duration-300"
          style={{ width: `${clamped}%` }}
        />
      </div>
      {message && (
        <p className="text-xs text-text-secondary">{message}</p>
      )}
    </div>
  );
}
