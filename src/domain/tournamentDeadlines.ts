import type {
  Match,
  RoundDeadlineHours,
  Tournament,
} from "./tournament";

const completedStatuses = new Set(["played", "walkover"]);
const millisecondsPerHour = 60 * 60 * 1000;

export interface DeadlineCountdown {
  expired: boolean;
  remainingSeconds: number;
}

export function getRoundStartTime(matches: readonly Match[]): string | undefined {
  const startTimes = matches
    .map((match) => match.roundStartedAt)
    .filter((value): value is string => typeof value === "string")
    .map((value) => ({ value, timestamp: Date.parse(value) }))
    .filter(({ timestamp }) => Number.isFinite(timestamp))
    .sort((first, second) => first.timestamp - second.timestamp);
  return startTimes[0]?.value;
}

export function getDeadlineCountdown(
  startedAt: string | undefined,
  durationHours: RoundDeadlineHours | undefined,
  now: number,
): DeadlineCountdown | null {
  if (startedAt === undefined || durationHours === undefined) return null;
  const startedAtMilliseconds = Date.parse(startedAt);
  if (!Number.isFinite(startedAtMilliseconds)) return null;
  const remainingMilliseconds =
    startedAtMilliseconds + durationHours * millisecondsPerHour - now;
  return {
    expired: remainingMilliseconds <= 0,
    remainingSeconds: Math.max(0, Math.ceil(remainingMilliseconds / 1000)),
  };
}

export function isMatchDeadlineExpired(
  match: Match,
  durationHours: RoundDeadlineHours | undefined,
  now: number,
): boolean {
  if (completedStatuses.has(match.status)) return false;
  return (
    getDeadlineCountdown(match.roundStartedAt, durationHours, now)?.expired ?? false
  );
}

function getActiveRound(matches: readonly Match[]): number | undefined {
  const rounds = [...new Set(matches.map((match) => match.round))].sort(
    (first, second) => first - second,
  );
  for (const round of rounds) {
    const roundMatches = matches.filter((match) => match.round === round);
    const incompleteMatches = roundMatches.filter(
      (match) => !completedStatuses.has(match.status),
    );
    if (incompleteMatches.length === 0) continue;
    if (
      incompleteMatches.some(
        (match) => match.homeTeamId === null || match.awayTeamId === null,
      )
    ) {
      return undefined;
    }
    return round;
  }
  return undefined;
}

export function startActiveRoundDeadline(
  tournament: Tournament,
  now: Date = new Date(),
): Tournament {
  const durationHours = tournament.settings.roundDeadlineHours;
  if (durationHours === undefined) return tournament;
  const activeRound = getActiveRound(tournament.matches);
  if (activeRound === undefined) return tournament;

  const incompleteMatches = tournament.matches.filter(
    (match) =>
      match.round === activeRound && !completedStatuses.has(match.status),
  );
  const startedAt =
    getRoundStartTime(incompleteMatches) ?? now.toISOString();
  const hasUnstartedMatch = incompleteMatches.some(
    (match) => match.roundStartedAt === undefined,
  );
  if (!hasUnstartedMatch) return tournament;

  return {
    ...tournament,
    matches: tournament.matches.map((match) =>
      match.round === activeRound &&
      !completedStatuses.has(match.status) &&
      match.roundStartedAt === undefined
        ? { ...match, roundStartedAt: startedAt }
        : match,
    ),
  };
}
