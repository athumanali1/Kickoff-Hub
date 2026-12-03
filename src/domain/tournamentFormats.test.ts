import { describe, expect, it } from "vitest";
import {
  areFinalistsSet,
  clearTournamentFixtures,
  generateInitialTournamentSchedule,
  generateTournamentPlayoffs,
  getKnockoutEliminationRoundLabel,
  getKnockoutRoundLabel,
  getKnockoutTeamStatus,
  getKnockoutTieResult,
  getThirdPlaceWinner,
  getTournamentRunnerUp,
  isKnockoutMatchLocked,
  getTournamentWinner,
  getKnockoutQualificationStatus,
  isTournamentComplete,
} from "./tournamentFormats";
import type { Tournament, TournamentFormat } from "./tournament";

function createTournament(format: TournamentFormat, teamCount: number): Tournament {
  const teams = Array.from({ length: teamCount }, (_, index) => ({
    id: `team-${index + 1}`,
    name: `Team ${index + 1}`,
  }));
  return {
    id: "tournament",
    name: "Test tournament",
    format,
    status: "setup",
    fixturesLocked: false,
    settings: {
      leagueLegs: 1,
      points: { win: 3, draw: 1, loss: 0 },
      tiebreakers: ["goalDifference", "goalsScored", "headToHead"],
      ...(format === "groups-knockout"
        ? {
            groups: {
              count: 2,
              teamsPerGroup: Math.max(2, Math.ceil(teamCount / 2)),
              split: "manual" as const,
              assignments: Object.fromEntries(
                teams.map((team, index) => [team.id, index % 2]),
              ),
            },
            qualification: { mode: "per-group" as const, count: 2 },
          }
        : format === "league-knockout"
          ? { qualification: { mode: "overall" as const, count: 4 } }
          : {}),
    },
    teams,
    stages: [],
    matches: [],
  };
}

describe("getTournamentWinner", () => {
  it("returns the winner of a completed knockout final", () => {
    const tournament = createTournament("knockout", 2);
    tournament.stages = [{ id: "finals", type: "knockout", teamIds: ["team-1", "team-2"] }];
    tournament.matches = [{
      id: "final",
      stageId: "finals",
      round: 1,
      homeTeamId: "team-1",
      awayTeamId: "team-2",
      status: "played",
      homeScore: 1,
      awayScore: 2,
    }];

    expect(getTournamentWinner(tournament)?.id).toBe("team-2");
  });

  it("returns the league table leader when there is no knockout stage", () => {
    const tournament = createTournament("league", 2);
    tournament.stages = [{ id: "league", type: "league", teamIds: ["team-1", "team-2"] }];
    tournament.matches = [{
      id: "match",
      stageId: "league",
      round: 1,
      homeTeamId: "team-1",
      awayTeamId: "team-2",
      status: "played",
      homeScore: 0,
      awayScore: 3,
    }];

    expect(getTournamentWinner(tournament)?.id).toBe("team-2");
  });

  it("does not return a league leader as champion in league-knockout format", () => {
    const tournament = createTournament("league-knockout", 2);
    tournament.stages = [{ id: "league", type: "league", teamIds: ["team-1", "team-2"] }];
    tournament.matches = [{
      id: "match",
      stageId: "league",
      round: 1,
      homeTeamId: "team-1",
      awayTeamId: "team-2",
      status: "played",
      homeScore: 0,
      awayScore: 3,
    }];

    expect(getTournamentWinner(tournament)).toBeUndefined();
    expect(isTournamentComplete(tournament)).toBe(false);
  });

  it("reports the third-place winner separately from the champion", () => {
    const tournament = createTournament("knockout", 4);
    tournament.stages = [{ id: "finals", type: "knockout", teamIds: tournament.teams.map((team) => team.id) }];
    tournament.matches = [
      {
        id: "final",
        stageId: "finals",
        round: 2,
        homeTeamId: "team-1",
        awayTeamId: "team-2",
        status: "played",
        homeScore: 2,
        awayScore: 0,
      },
      {
        id: "third-place",
        stageId: "finals",
        round: 2,
        homeTeamId: "team-3",
        awayTeamId: "team-4",
        status: "played",
        homeScore: 1,
        awayScore: 3,
        bracketPosition: "third-place",
      },
    ];

    expect(getTournamentWinner(tournament)?.id).toBe("team-1");
    expect(getTournamentRunnerUp(tournament)?.id).toBe("team-2");
    expect(getThirdPlaceWinner(tournament)?.id).toBe("team-4");
  });
});

describe("getKnockoutQualificationStatus", () => {
  it("waits for the bracket before reporting whether a linked team qualified", () => {
    const tournament = createTournament("league-knockout", 4);

    expect(getKnockoutQualificationStatus(tournament, ["team-3"])).toBe("pending");

    tournament.stages = [
      { id: "league", type: "league", teamIds: tournament.teams.map((team) => team.id) },
      { id: "playoff", type: "knockout", teamIds: ["team-1", "team-2"] },
    ];

    expect(getKnockoutQualificationStatus(tournament, ["team-3"])).toBe("not-qualified");
    expect(getKnockoutQualificationStatus(tournament, ["team-1"])).toBe("qualified");
    expect(getKnockoutQualificationStatus(tournament, ["team-1", "team-3"])).toBe(
      "qualified",
    );
  });
});

describe("knockout round labels and team status", () => {
  it("uses bracket names for knockout rounds", () => {
    expect(getKnockoutRoundLabel(16, 1, 4)).toBe("Round of 16");
    expect(getKnockoutRoundLabel(16, 2, 4)).toBe("Quarter-finals");
    expect(getKnockoutRoundLabel(16, 3, 4)).toBe("Semi-finals");
    expect(getKnockoutRoundLabel(4, 2, 2, true)).toBe(
      "Final and third-place playoff",
    );
    expect(getKnockoutRoundLabel(4, 2, 2, true, false)).toBe(
      "Third-place playoff",
    );
  });

  it("identifies an eliminated team and sends semifinal losers to third place", () => {
    const quarterFinalTournament = createTournament("knockout", 8);
    const quarterFinalSchedule = generateInitialTournamentSchedule(quarterFinalTournament);
    quarterFinalTournament.stages = quarterFinalSchedule.stages;
    const quarterFinal = quarterFinalSchedule.matches.find((match) => match.round === 1);
    expect(quarterFinal).toBeDefined();
    expect(quarterFinal?.homeTeamId).not.toBeNull();
    if (!quarterFinal?.homeTeamId) throw new Error("Knockout match has no home team.");
    quarterFinalTournament.matches = quarterFinalSchedule.matches.map((match) =>
      match.id === quarterFinal.id
        ? { ...match, status: "played", homeScore: 0, awayScore: 1 }
        : match,
    );
    expect(getKnockoutTeamStatus(quarterFinalTournament, [quarterFinal.homeTeamId])).toBe(
      "eliminated",
    );
    expect(
      getKnockoutEliminationRoundLabel(quarterFinalTournament, [quarterFinal.homeTeamId]),
    ).toBe("Quarter-finals");

    const semifinalTournament = createTournament("knockout", 4);
    const semifinalSchedule = generateInitialTournamentSchedule(semifinalTournament);
    semifinalTournament.stages = semifinalSchedule.stages;
    const semifinal = semifinalSchedule.matches.find((match) => match.round === 1);
    expect(semifinal).toBeDefined();
    expect(semifinal?.homeTeamId).not.toBeNull();
    if (!semifinal?.homeTeamId) throw new Error("Semifinal has no home team.");
    semifinalTournament.matches = semifinalSchedule.matches.map((match) =>
      match.id === semifinal.id
        ? { ...match, status: "played", homeScore: 0, awayScore: 1 }
        : match,
    );
    expect(getKnockoutTeamStatus(semifinalTournament, [semifinal.homeTeamId])).toBe(
      "third-place",
    );
    expect(
      getKnockoutEliminationRoundLabel(semifinalTournament, [semifinal.homeTeamId]),
    ).toBeNull();
  });
});

describe("isKnockoutMatchLocked", () => {
  it("locks every earlier-round match once any later-round result is saved", () => {
    const tournament = createTournament("knockout", 8);
    const schedule = generateInitialTournamentSchedule(tournament);
    tournament.stages = schedule.stages;
    tournament.matches = schedule.matches.map((match) =>
      match.round === 1
        ? { ...match, status: "played" as const, homeScore: 1, awayScore: 0 }
        : match.id === schedule.matches.find((candidate) => candidate.round === 2)?.id
          ? { ...match, status: "played" as const, homeScore: 1, awayScore: 0 }
          : match,
    );

    for (const match of tournament.matches.filter((candidate) => candidate.round === 1)) {
      expect(isKnockoutMatchLocked(tournament, match.id)).toBe(true);
    }
    const savedSemi = tournament.matches.find(
      (match) => match.round === 2 && match.status === "played",
    );
    expect(savedSemi).toBeDefined();
    if (savedSemi) expect(isKnockoutMatchLocked(tournament, savedSemi.id)).toBe(false);
  });

  it("locks a round after all its results have been saved", () => {
    const tournament = createTournament("knockout", 4);
    const schedule = generateInitialTournamentSchedule(tournament);
    tournament.stages = schedule.stages;
    tournament.matches = schedule.matches.map((match) =>
      match.round === 1
        ? { ...match, status: "played" as const, homeScore: 1, awayScore: 0 }
        : match,
    );

    for (const match of tournament.matches.filter((candidate) => candidate.round === 1)) {
      expect(isKnockoutMatchLocked(tournament, match.id)).toBe(true);
    }
  });

  it("keeps a two-leg round editable until every leg is recorded, then locks it", () => {
    const tournament = createTournament("league-knockout", 4);
    tournament.settings.knockout = {
      legs: 2,
      drawResolution: "extra-time-then-penalties",
      draw: "seeded",
    };
    const leagueSchedule = generateInitialTournamentSchedule(tournament);
    tournament.stages = leagueSchedule.stages;
    tournament.matches = leagueSchedule.matches.map((match) => ({
      ...match,
      status: "played",
      homeScore: 1,
      awayScore: 0,
    }));

    const playoffs = generateTournamentPlayoffs(tournament);
    expect(playoffs).not.toBeNull();
    if (!playoffs) return;
    tournament.stages = [...tournament.stages, ...playoffs.stages];
    tournament.matches = [...tournament.matches, ...playoffs.matches];

    const firstRound = tournament.matches.filter(
      (match) => match.stageId === playoffs.stages[0]?.id && match.round === 1,
    );
    const lastLeg = firstRound[firstRound.length - 1];
    expect(lastLeg).toBeDefined();
    tournament.matches = tournament.matches.map((match) =>
      match.stageId === playoffs.stages[0]?.id && match.round === 1 && match.id !== lastLeg?.id
        ? { ...match, status: "played", homeScore: 1, awayScore: 0 }
        : match,
    );

    const firstLeg = firstRound[0];
    expect(firstLeg).toBeDefined();
    if (firstLeg) {
      expect(isKnockoutMatchLocked(tournament, firstLeg.id)).toBe(false);
    }

    tournament.matches = tournament.matches.map((match) =>
      match.id === lastLeg?.id
        ? { ...match, status: "played", homeScore: 1, awayScore: 0 }
        : match,
    );
    if (firstLeg) {
      expect(isKnockoutMatchLocked(tournament, firstLeg.id)).toBe(true);
    }
  });
});

describe("clearTournamentFixtures", () => {
  it("removes knockout fixtures while retaining league fixtures", () => {
    const tournament = createTournament("league-knockout", 4);
    tournament.stages = [
      { id: "league", type: "league", teamIds: ["team-1", "team-2", "team-3", "team-4"] },
      { id: "playoff", type: "knockout", teamIds: ["team-1", "team-2", "team-3", "team-4"] },
    ];
    tournament.matches = [
      {
        id: "league-match",
        stageId: "league",
        round: 1,
        homeTeamId: "team-1",
        awayTeamId: "team-2",
        status: "played",
        homeScore: 2,
        awayScore: 1,
      },
      {
        id: "playoff-match",
        stageId: "playoff",
        round: 1,
        homeTeamId: "team-1",
        awayTeamId: "team-2",
        status: "played",
        homeScore: 1,
        awayScore: 0,
      },
    ];

    const cleared = clearTournamentFixtures(tournament, "knockout");

    expect(cleared.stages.map((stage) => stage.id)).toEqual(["league"]);
    expect(cleared.matches.map((match) => match.id)).toEqual(["league-match"]);
    expect(cleared.status).toBe("running");
    expect(cleared.fixturesLocked).toBe(true);
  });

  it("removes qualifying and knockout fixtures when clearing the full schedule", () => {
    const tournament = createTournament("groups-knockout", 4);
    tournament.stages = [
      { id: "group-a", type: "group", teamIds: ["team-1", "team-3"] },
      { id: "group-b", type: "group", teamIds: ["team-2", "team-4"] },
      { id: "playoff", type: "knockout", teamIds: ["team-1", "team-2", "team-3", "team-4"] },
    ];
    tournament.matches = tournament.stages.map((stage, index) => ({
      id: `${stage.id}-match`,
      stageId: stage.id,
      round: index + 1,
      homeTeamId: stage.teamIds[0],
      awayTeamId: stage.teamIds[1],
      status: "played",
      homeScore: 1,
      awayScore: 0,
    }));

    const cleared = clearTournamentFixtures(tournament, "all");

    expect(cleared.stages).toEqual([]);
    expect(cleared.matches).toEqual([]);
    expect(cleared.status).toBe("setup");
    expect(cleared.fixturesLocked).toBe(false);
  });
});

describe("generateInitialTournamentSchedule", () => {
  it("creates distinct league and knockout stage structures", () => {
    const league = generateInitialTournamentSchedule(createTournament("league", 4));
    const knockout = generateInitialTournamentSchedule(createTournament("knockout", 4));

    expect(league.stages.map((stage) => stage.type)).toEqual(["league"]);
    expect(league.matches).toHaveLength(6);
    expect(knockout.stages.map((stage) => stage.type)).toEqual(["knockout"]);
    expect(knockout.matches.filter((match) => match.round === 1)).toHaveLength(2);
    expect(
      knockout.matches.filter(
        (match) => match.round === 2 && match.bracketPosition !== "third-place",
      ),
    ).toHaveLength(1);
    expect(knockout.matches.filter((match) => match.round === 2)).toHaveLength(2);
  });

  it("only opens a live room after both finalists are known", () => {
    const tournament = createTournament("knockout", 4);
    const schedule = generateInitialTournamentSchedule(tournament);
    tournament.stages = schedule.stages;
    tournament.matches = schedule.matches;

    expect(areFinalistsSet(tournament)).toBe(false);

    const final = tournament.matches.find((match) => match.round === 2);
    expect(final).toBeDefined();
    tournament.matches = tournament.matches.map((match) =>
      match.id === final?.id
        ? { ...match, homeTeamId: "team-1", awayTeamId: "team-2" }
        : match,
    );

    expect(areFinalistsSet(tournament)).toBe(true);
  });

  it("uses manually selected first-round knockout pairs and advances all winners into the bracket", () => {
    const tournament = createTournament("knockout", 4);
    const schedule = generateInitialTournamentSchedule(tournament, {
      knockoutDrawMode: "manual",
      manualKnockoutPairs: [
        ["team-1", "team-3"],
        ["team-2", "team-4"],
      ],
    });

    expect(
      schedule.matches
        .filter((match) => match.round === 1)
        .map((match) => [match.homeTeamId, match.awayTeamId]),
    ).toEqual([
      ["team-1", "team-3"],
      ["team-2", "team-4"],
    ]);
    expect(() =>
      generateInitialTournamentSchedule(tournament, {
        knockoutDrawMode: "manual",
        manualKnockoutPairs: [
          ["team-1", "team-1"],
          ["team-2", "team-4"],
        ],
      }),
    ).toThrow("pair every team exactly once");
  });

  it("randomly draws all teams into first-round knockout matches", () => {
    const schedule = generateInitialTournamentSchedule(
      createTournament("knockout", 8),
      { knockoutDrawMode: "random" },
    );
    const firstRoundTeams = schedule.matches
      .filter((match) => match.round === 1)
      .flatMap((match) => [match.homeTeamId, match.awayTeamId]);

    expect(firstRoundTeams).toHaveLength(8);
    expect(new Set(firstRoundTeams).size).toBe(8);
    expect(firstRoundTeams.every(Boolean)).toBe(true);
  });

  it("starts league-knockout with a league stage and groups-knockout with separate groups", () => {
    const leaguePlayoff = generateInitialTournamentSchedule(
      createTournament("league-knockout", 6),
    );
    const groupsPlayoff = generateInitialTournamentSchedule(
      createTournament("groups-knockout", 6),
    );

    expect(leaguePlayoff.stages.map((stage) => stage.type)).toEqual(["league"]);
    expect(groupsPlayoff.stages.map((stage) => stage.groupName)).toEqual(["Group A", "Group B"]);
    expect(groupsPlayoff.stages.map((stage) => stage.teamIds)).toEqual([
      ["team-1", "team-3", "team-5"],
      ["team-2", "team-4", "team-6"],
    ]);
    expect(groupsPlayoff.matches).toHaveLength(6);
  });

  it("does not create group fixtures when there are too few teams", () => {
    expect(() =>
      generateInitialTournamentSchedule(createTournament("groups-knockout", 3)),
    ).toThrow("needs exactly 4 teams");
  });

  it("supports two-team groups", () => {
    const schedule = generateInitialTournamentSchedule(
      createTournament("groups-knockout", 4),
    );

    expect(schedule.stages.map((stage) => stage.teamIds)).toEqual([
      ["team-1", "team-3"],
      ["team-2", "team-4"],
    ]);
    expect(schedule.matches).toHaveLength(2);
  });

  it("requires manual group assignments to fill each group exactly", () => {
    const tournament = createTournament("groups-knockout", 8);
    const assignments = Object.fromEntries(
      tournament.teams.map((team, index) => [team.id, Math.floor(index / 4)]),
    );
    tournament.settings.groups = {
      count: 2,
      teamsPerGroup: 4,
      split: "manual",
      assignments,
    };

    delete assignments["team-1"];
    expect(() => generateInitialTournamentSchedule(tournament)).toThrow(
      "Assign every team to a group",
    );

    assignments["team-1"] = 1;
    expect(() => generateInitialTournamentSchedule(tournament)).toThrow(
      "Assign exactly 4 teams to every group",
    );
  });

  it.each([
    [2, 2, 2],
    [4, 2, 1],
    [2, 4, 4],
    [4, 2, 2],
    [8, 2, 1],
  ])(
    "creates %i groups of %i teams with %i qualifiers per group",
    (groupCount, teamsPerGroup, advancingPerGroup) => {
      const tournament = createTournament(
        "groups-knockout",
        groupCount * teamsPerGroup,
      );
      tournament.settings.groups = {
        count: groupCount,
        teamsPerGroup,
        split: "manual",
        assignments: Object.fromEntries(
          tournament.teams.map((team, index) => [team.id, index % groupCount]),
        ),
      };
      tournament.settings.qualification = {
        mode: "per-group",
        count: advancingPerGroup,
      };

      const schedule = generateInitialTournamentSchedule(tournament);
      tournament.stages = schedule.stages;
      tournament.matches = schedule.matches.map((match) => ({
        ...match,
        status: "played",
        homeScore: 1,
        awayScore: 0,
      }));
      const playoffs = generateTournamentPlayoffs(tournament);
      const bracket = playoffs?.stages[0];
      const firstRound = playoffs?.matches.filter((match) => match.round === 1) ?? [];
      const groupByTeam = new Map(
        schedule.stages.flatMap((stage) =>
          stage.teamIds.map((teamId) => [teamId, stage.id] as const),
        ),
      );

      expect(schedule.stages).toHaveLength(groupCount);
      expect(schedule.stages.every((stage) => stage.teamIds.length === teamsPerGroup)).toBe(true);
      expect(bracket?.teamIds).toHaveLength(groupCount * advancingPerGroup);
      expect(firstRound).toHaveLength((groupCount * advancingPerGroup) / 2);
      expect(
        firstRound.every(
          (match) =>
            groupByTeam.get(match.homeTeamId ?? "") !==
            groupByTeam.get(match.awayTeamId ?? ""),
        ),
      ).toBe(true);
    },
  );

  it("rejects group settings that do not produce four or eight qualifiers", () => {
    const tournament = createTournament("groups-knockout", 8);
    tournament.settings.groups = {
      count: 2,
      teamsPerGroup: 4,
      split: "manual",
      assignments: Object.fromEntries(
        tournament.teams.map((team, index) => [team.id, index % 2]),
      ),
    };
    tournament.settings.qualification = { mode: "per-group", count: 3 };

    expect(() => generateInitialTournamentSchedule(tournament)).toThrow(
      "exactly 4 teams to the semifinals or 8 teams to the quarter-finals",
    );
  });

  it("accepts only knockout sizes of 2, 4, 8, and 16", () => {
    for (const teamCount of [2, 4, 8, 16]) {
      expect(() =>
        generateInitialTournamentSchedule(createTournament("knockout", teamCount)),
      ).not.toThrow();
    }

    for (const teamCount of [0, 1, 17]) {
      expect(() =>
        generateInitialTournamentSchedule(createTournament("knockout", teamCount)),
      ).toThrow();
    }
    for (const teamCount of [3, 6]) {
      expect(() =>
        generateInitialTournamentSchedule(createTournament("knockout", teamCount)),
      ).toThrow(/2, 4, 8, or 16 teams/);
    }
  });

  it("leaves league formats unrestricted while capping bracket formats at 16 teams", () => {
    expect(() =>
      generateInitialTournamentSchedule(createTournament("league", 17)),
    ).not.toThrow();
    expect(() =>
      generateInitialTournamentSchedule(createTournament("league-knockout", 17)),
    ).not.toThrow();
    expect(() =>
      generateInitialTournamentSchedule(createTournament("knockout", 17)),
    ).toThrow(/no more than 16 teams/);
    expect(() =>
      generateInitialTournamentSchedule(createTournament("groups-knockout", 17)),
    ).toThrow(/no more than 16 teams/);
  });

  it("adds a third-place match after the semifinals for brackets with at least four teams", () => {
    const schedule = generateInitialTournamentSchedule(createTournament("knockout", 4));
    const thirdPlaceMatch = schedule.matches.find(
      (match) => match.bracketPosition === "third-place",
    );
    const finalMatch = schedule.matches.find(
      (match) => match.bracketPosition !== "third-place" && match.round === 2,
    );

    expect(thirdPlaceMatch).toMatchObject({
      round: finalMatch?.round,
      homeTeamId: null,
      awayTeamId: null,
      status: "scheduled",
    });
    expect(finalMatch).toBeDefined();
    expect(
      generateInitialTournamentSchedule(createTournament("knockout", 2)).matches.some(
        (match) => match.bracketPosition === "third-place",
      ),
    ).toBe(false);
  });

  it("uses the championship final as the last result that completes a bracket", () => {
    const tournament = createTournament("knockout", 4);
    const schedule = generateInitialTournamentSchedule(tournament);
    tournament.stages = schedule.stages;
    const finalMatch = schedule.matches.find(
      (match) => match.bracketPosition !== "third-place" && match.round === 2,
    );
    tournament.matches = schedule.matches.map((match) => ({
      ...match,
      status: match.id === finalMatch?.id ? "scheduled" : "played",
      homeScore: match.id === finalMatch?.id ? null : 1,
      awayScore: match.id === finalMatch?.id ? null : 0,
    }));

    expect(isTournamentComplete(tournament)).toBe(false);
    tournament.matches = tournament.matches.map((match) =>
      match.id === finalMatch?.id
        ? { ...match, status: "played", homeScore: 2, awayScore: 1 }
        : match,
    );
    expect(isTournamentComplete(tournament)).toBe(true);
  });

  it("does not let a third-place result lock the championship final", () => {
    const tournament = createTournament("knockout", 4);
    const schedule = generateInitialTournamentSchedule(tournament);
    tournament.stages = schedule.stages;
    const finalMatch = schedule.matches.find(
      (match) => match.bracketPosition !== "third-place" && match.round === 2,
    );
    const thirdPlaceMatch = schedule.matches.find(
      (match) => match.bracketPosition === "third-place",
    );
    tournament.matches = schedule.matches.map((match) => {
      if (match.id === finalMatch?.id) {
        return { ...match, homeTeamId: "team-1", awayTeamId: "team-2" };
      }
      if (match.id === thirdPlaceMatch?.id) {
        return {
          ...match,
          homeTeamId: "team-3",
          awayTeamId: "team-4",
          status: "played",
          homeScore: 1,
          awayScore: 0,
        };
      }
      return {
        ...match,
        status: "played",
        homeScore: 1,
        awayScore: 0,
      };
    });

    expect(isKnockoutMatchLocked(tournament, finalMatch?.id ?? "")).toBe(false);
    expect(isKnockoutMatchLocked(tournament, thirdPlaceMatch?.id ?? "")).toBe(false);
  });
});

describe("generateTournamentPlayoffs", () => {
  it.each([
    [3, 2],
    [9, 4],
    [10, 8],
  ])("qualifies %i league teams to a %i-team bracket", (teamCount, qualifierCount) => {
    const tournament = createTournament("league-knockout", teamCount);
    const schedule = generateInitialTournamentSchedule(tournament);
    tournament.stages = schedule.stages;
    tournament.matches = schedule.matches.map((match) => ({
      ...match,
      status: "played",
      homeScore: 1,
      awayScore: 0,
    }));

    const playoffs = generateTournamentPlayoffs(tournament);
    const bracket = playoffs?.stages[0];
    const firstRound = playoffs?.matches.filter((match) => match.round === 1) ?? [];
    const expectedPairs = Array.from({ length: qualifierCount / 2 }, (_, index) =>
      [bracket?.teamIds[index], bracket?.teamIds[qualifierCount - index - 1]]
        .sort()
        .join(":"),
    ).sort();
    const actualPairs = firstRound
      .map((match) => [match.homeTeamId, match.awayTeamId].sort().join(":"))
      .sort();

    expect(bracket?.teamIds).toHaveLength(qualifierCount);
    expect(firstRound).toHaveLength(qualifierCount / 2);
    expect(actualPairs).toEqual(expectedPairs);
  });

  it("waits until the league stage is complete before creating playoffs", () => {
    const tournament = createTournament("league-knockout", 4);
    const schedule = generateInitialTournamentSchedule(tournament);
    tournament.stages = schedule.stages;
    tournament.matches = schedule.matches;

    expect(generateTournamentPlayoffs(tournament)).toBeNull();

    tournament.matches = tournament.matches.map((match) => ({
      ...match,
      status: "played",
      homeScore: 1,
      awayScore: 0,
    }));
    expect(generateTournamentPlayoffs(tournament)?.stages[0]?.type).toBe("knockout");
  });

  it("pairs group qualifiers against teams from other groups", () => {
    const tournament = createTournament("groups-knockout", 6);
    const schedule = generateInitialTournamentSchedule(tournament);
    tournament.stages = schedule.stages;
    tournament.matches = schedule.matches.map((match) => ({
      ...match,
      status: "played",
      homeScore: 1,
      awayScore: 0,
    }));

    const playoffs = generateTournamentPlayoffs(tournament);
    const groupByTeam = new Map(
      schedule.stages.flatMap((stage) => stage.teamIds.map((teamId) => [teamId, stage.id] as const)),
    );
    const semifinals = playoffs?.matches.filter((match) => match.round === 1) ?? [];

    expect(semifinals).toHaveLength(2);
    expect(
      semifinals.every(
        (match) => groupByTeam.get(match.homeTeamId ?? "") !== groupByTeam.get(match.awayTeamId ?? ""),
      ),
    ).toBe(true);
  });

  it("creates home-and-away playoff legs and advances ties on aggregate", () => {
    const tournament = createTournament("league-knockout", 4);
    tournament.settings.knockout = {
      legs: 2,
      drawResolution: "extra-time-then-penalties",
      draw: "seeded",
    };
    const qualifyingSchedule = generateInitialTournamentSchedule(tournament);
    tournament.stages = qualifyingSchedule.stages;
    tournament.matches = qualifyingSchedule.matches.map((match) => ({
      ...match,
      status: "played",
      homeScore: 1,
      awayScore: 0,
    }));

    const playoff = generateTournamentPlayoffs(tournament);
    const firstTie =
      playoff?.matches.filter((match) => match.round === 1 && match.bracketTie === 1) ?? [];
    expect(firstTie.map((match) => match.leg)).toEqual([1, 2]);
    expect(firstTie[0]?.homeTeamId).toBe(firstTie[1]?.awayTeamId);
    expect(firstTie[0]?.awayTeamId).toBe(firstTie[1]?.homeTeamId);

    const completedTie = firstTie.map((match, index) => ({
      ...match,
      status: "played" as const,
      homeScore: index === 0 ? 2 : 1,
      awayScore: index === 0 ? 0 : 0,
    }));
    const levelAggregateTie = completedTie.map((match) => ({
      ...match,
      homeScore: 1,
      awayScore: 0,
    }));
    expect(getKnockoutTieResult(levelAggregateTie, levelAggregateTie[0].id)).toBeUndefined();
    expect(getKnockoutTieResult(completedTie, completedTie[0].id)).toEqual({
      winnerTeamId: firstTie[0]?.homeTeamId,
      loserTeamId: firstTie[0]?.awayTeamId,
    });
    const thirdPlaceMatches =
      playoff?.matches.filter((match) => match.bracketPosition === "third-place") ?? [];
    const finalMatches =
      playoff?.matches.filter(
        (match) => match.round === 2 && match.bracketPosition !== "third-place",
      ) ?? [];
    expect(thirdPlaceMatches).toHaveLength(1);
    expect(thirdPlaceMatches[0]?.leg).toBeUndefined();
    expect(finalMatches).toHaveLength(1);
    expect(finalMatches[0]?.leg).toBeUndefined();
  });
});
