import { describe, expect, it } from "vitest";
import {
  generateInitialTournamentSchedule,
  generateTournamentPlayoffs,
  getKnockoutTieResult,
} from "./tournamentFormats";
import { autoFillFixtureScores } from "./testFixtures";
import type { Tournament, TournamentFormat } from "./tournament";

function createTournament(format: TournamentFormat, teamCount: number): Tournament {
  const teams = Array.from({ length: teamCount }, (_, index) => ({
    id: `team-${index + 1}`,
    name: `Team ${index + 1}`,
  }));
  return {
    id: "test-tournament",
    name: "Test tournament",
    format,
    status: "running",
    settings: {
      leagueLegs: 1,
      points: { win: 3, draw: 1, loss: 0 },
      tiebreakers: ["goalDifference", "goalsScored", "headToHead"],
      ...(format === "groups-knockout"
        ? {
            groups: { count: 2, split: "manual" as const },
            qualification: { mode: "per-group" as const, count: 2 },
          }
        : {}),
    },
    teams,
    stages: [],
    matches: [],
  };
}

describe("autoFillFixtureScores", () => {
  it("fills all league fixtures with saved scores", () => {
    const tournament = createTournament("league", 4);
    const schedule = generateInitialTournamentSchedule(tournament);
    tournament.stages = schedule.stages;
    tournament.matches = schedule.matches;

    const filled = autoFillFixtureScores(tournament);

    expect(filled.matches.every(
      (match) => match.status === "played" && match.homeScore !== null && match.awayScore !== null,
    )).toBe(true);
    expect(filled.status).toBe("finished");
  });

  it("keeps a league-knockout tournament running after filling only its league stage", () => {
    const tournament = createTournament("league-knockout", 4);
    const schedule = generateInitialTournamentSchedule(tournament);
    tournament.stages = schedule.stages;
    tournament.matches = schedule.matches;

    const filled = autoFillFixtureScores(tournament);

    expect(filled.status).toBe("running");
  });

  it("fills scores through the semifinals and leaves the final and third-place match unplayed", () => {
    const tournament = createTournament("knockout", 8);
    const schedule = generateInitialTournamentSchedule(tournament);
    tournament.stages = schedule.stages;
    tournament.matches = schedule.matches;

    const filled = autoFillFixtureScores(tournament);

    expect(
      filled.matches
        .filter((match) => match.round < 3)
        .every((match) => match.homeScore !== match.awayScore),
    ).toBe(true);
    const final = filled.matches.find(
      (match) => match.round === 3 && match.bracketPosition === undefined,
    );
    const thirdPlaceMatch = filled.matches.find(
      (match) => match.bracketPosition === "third-place",
    );
    expect(final?.status).toBe("scheduled");
    expect(final?.homeTeamId).not.toBeNull();
    expect(final?.awayTeamId).not.toBeNull();
    expect(thirdPlaceMatch?.status).toBe("scheduled");
    expect(thirdPlaceMatch?.homeTeamId).not.toBeNull();
    expect(thirdPlaceMatch?.awayTeamId).not.toBeNull();
    expect([final?.homeTeamId, final?.awayTeamId]).not.toContain(thirdPlaceMatch?.homeTeamId);
    expect([final?.homeTeamId, final?.awayTeamId]).not.toContain(thirdPlaceMatch?.awayTeamId);
    expect(filled.status).toBe("running");
  });

  it("uses aggregate winners for two-leg semifinals while leaving final fixtures unplayed", () => {
    const tournament = createTournament("league-knockout", 4);
    tournament.settings.knockout = {
      legs: 2,
      drawResolution: "extra-time-then-penalties",
      draw: "seeded",
    };
    const leagueSchedule = generateInitialTournamentSchedule(tournament);
    tournament.stages = leagueSchedule.stages;
    tournament.matches = leagueSchedule.matches;

    const filledLeague = autoFillFixtureScores(tournament);
    const playoffs = generateTournamentPlayoffs(filledLeague);
    expect(playoffs).not.toBeNull();
    if (!playoffs) return;

    const tournamentWithPlayoffs = {
      ...filledLeague,
      stages: [...filledLeague.stages, ...playoffs.stages],
      matches: [...filledLeague.matches, ...playoffs.matches],
    };
    const filled = autoFillFixtureScores(tournamentWithPlayoffs);
    const playoffStageId = playoffs.stages[0]?.id;
    const final = filled.matches.find(
      (match) =>
        match.stageId === playoffStageId &&
        match.round === 2 &&
        match.bracketPosition === undefined,
    );
    const thirdPlace = filled.matches.find(
      (match) => match.stageId === playoffStageId && match.bracketPosition === "third-place",
    );
    const semifinalTies = [...new Set(
      filled.matches
        .filter((match) => match.stageId === playoffStageId && match.round === 1)
        .map((match) => match.bracketTie),
    )];

    expect(semifinalTies).toHaveLength(2);
    for (const bracketTie of semifinalTies) {
      const tie = filled.matches.find(
        (match) => match.stageId === playoffStageId && match.round === 1 && match.bracketTie === bracketTie,
      );
      expect(tie && getKnockoutTieResult(filled.matches, tie.id)).toBeDefined();
    }
    expect(final?.status).toBe("scheduled");
    expect(final?.homeTeamId).not.toBeNull();
    expect(final?.awayTeamId).not.toBeNull();
    expect(thirdPlace?.status).toBe("scheduled");
    expect(thirdPlace?.homeTeamId).not.toBeNull();
    expect(thirdPlace?.awayTeamId).not.toBeNull();
  });
});
