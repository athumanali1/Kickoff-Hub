import { describe, expect, it } from "vitest";
import type { Match, Tournament } from "./tournament";
import {
  getDeadlineCountdown,
  isMatchDeadlineExpired,
  startActiveRoundDeadline,
} from "./tournamentDeadlines";

function createTournament(matches: Match[]): Tournament {
  return {
    id: "cup",
    name: "Deadline Cup",
    format: "league",
    settings: {
      roundDeadlineHours: 3,
      leagueLegs: 1,
      points: { win: 3, draw: 1, loss: 0 },
      tiebreakers: ["goalDifference", "goalsScored", "headToHead"],
    },
    status: "running",
    teams: [
      { id: "team-1", name: "Rovers" },
      { id: "team-2", name: "Harbor United" },
    ],
    stages: [{ id: "league", type: "league", teamIds: ["team-1", "team-2"] }],
    matches,
  };
}

function createMatch(
  id: string,
  round: number,
  homeTeamId: string | null,
  awayTeamId: string | null,
  status: Match["status"] = "scheduled",
): Match {
  return {
    id,
    stageId: "league",
    round,
    homeTeamId,
    awayTeamId,
    status,
    homeScore: status === "played" ? 1 : null,
    awayScore: status === "played" ? 0 : null,
  };
}

describe("round deadlines", () => {
  it("starts the first ready round and starts the next only when the current round is complete", () => {
    const now = new Date("2026-11-28T12:00:00.000Z");
    const tournament = createTournament([
      createMatch("round-1-match-1", 1, "team-1", "team-2"),
      createMatch("round-1-match-2", 1, "team-2", "team-1"),
      createMatch("round-2-match-1", 2, null, null),
    ]);

    const firstStarted = startActiveRoundDeadline(tournament, now);
    expect(firstStarted.matches[0].roundStartedAt).toBe(now.toISOString());
    expect(firstStarted.matches[1].roundStartedAt).toBe(now.toISOString());
    expect(firstStarted.matches[2].roundStartedAt).toBeUndefined();

    const oneResultSaved = {
      ...firstStarted,
      matches: firstStarted.matches.map((match) =>
        match.id === "round-1-match-1"
          ? { ...match, status: "played" as const, homeScore: 1, awayScore: 0 }
          : match,
      ),
    };
    const stillFirstRound = startActiveRoundDeadline(
      oneResultSaved,
      new Date("2026-11-28T12:30:00.000Z"),
    );
    expect(stillFirstRound.matches[1].roundStartedAt).toBe(now.toISOString());
    expect(stillFirstRound.matches[2].roundStartedAt).toBeUndefined();

    const roundComplete = {
      ...stillFirstRound,
      matches: stillFirstRound.matches.map((match) =>
        match.id === "round-1-match-2"
          ? { ...match, status: "played" as const, homeScore: 0, awayScore: 1 }
          : match.id === "round-2-match-1"
            ? { ...match, homeTeamId: "team-1", awayTeamId: "team-2" }
            : match,
      ),
    };
    const nextRoundStartedAt = new Date("2026-11-28T13:00:00.000Z");
    const nextRound = startActiveRoundDeadline(roundComplete, nextRoundStartedAt);
    expect(nextRound.matches[2].roundStartedAt).toBe(nextRoundStartedAt.toISOString());
  });

  it("does not start a round while a fixture is waiting for its teams", () => {
    const tournament = createTournament([
      createMatch("round-1", 1, "team-1", "team-2", "played"),
      createMatch("round-2", 2, "team-1", null),
    ]);

    expect(
      startActiveRoundDeadline(tournament, new Date("2026-11-28T12:00:00.000Z")),
    ).toBe(tournament);
  });

  it("counts down and expires at the configured duration", () => {
    const startedAt = "2026-11-28T12:00:00.000Z";
    expect(
      getDeadlineCountdown(startedAt, 3, Date.parse("2026-11-28T14:00:00.000Z")),
    ).toEqual({ expired: false, remainingSeconds: 3600 });
    expect(
      getDeadlineCountdown(startedAt, 3, Date.parse("2026-11-28T15:00:00.000Z")),
    ).toEqual({ expired: true, remainingSeconds: 0 });
    expect(
      isMatchDeadlineExpired(
        { ...createMatch("done", 1, "team-1", "team-2", "played"), roundStartedAt: startedAt },
        3,
        Date.parse("2026-11-28T16:00:00.000Z"),
      ),
    ).toBe(false);
  });
});
