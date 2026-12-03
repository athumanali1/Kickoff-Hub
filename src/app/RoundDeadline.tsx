import { useEffect, useState } from "react";
import type { RoundDeadlineHours } from "../domain/tournament";
import { getDeadlineCountdown } from "../domain/tournamentDeadlines";

export function useDeadlineClock(enabled: boolean): number {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [enabled]);

  return now;
}

export default function RoundDeadline({
  startedAt,
  durationHours,
  now,
}: {
  startedAt?: string;
  durationHours?: RoundDeadlineHours;
  now: number;
}) {
  const countdown = getDeadlineCountdown(startedAt, durationHours, now);
  if (!countdown) return null;

  const hours = Math.floor(countdown.remainingSeconds / 3600);
  const minutes = Math.floor((countdown.remainingSeconds % 3600) / 60);
  const seconds = countdown.remainingSeconds % 60;
  const label = countdown.expired
    ? "Expired"
    : `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")} remaining`;

  return (
    <span
      className={`round-deadline${countdown.expired ? " round-deadline-expired" : ""}`}
      aria-live="off"
    >
      {label}
    </span>
  );
}
