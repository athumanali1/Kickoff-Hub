import { calculateLeagueStandings, generateRoundRobinFixtures } from "./league";
import {
  MAX_BRACKET_TEAMS,
  type Match,
  type Stage,
  type Team,
  type Tournament,
  type TournamentFormat,
} from "./tournament";

export interface TournamentSchedule {
  stages: Stage[];
  matches: Match[];
}

export interface TournamentScheduleOptions {
  knockoutDrawMode?: "manual" | "random";
  manualKnockoutPairs?: readonly (readonly [string, string])[];
}

export type KnockoutQualificationStatus = "pending" | "qualified" | "not-qualified";
export type KnockoutTeamStatus = "eliminated" | "third-place";

export function getKnockoutRoundLabel(
  teamCount: number,
  round: number,
  finalRound: number,
  hasThirdPlaceMatch = false,
  hasChampionshipFinal = true,
): string {
  if (round !== finalRound && hasThirdPlaceMatch) return "Third-place playoff";
  if (round === finalRound) {
    if (hasThirdPlaceMatch) {
      return hasChampionshipFinal ? "Final and third-place playoff" : "Third-place playoff";
    }
    return "Final";
  }

  const teamsInRound = teamCount / 2 ** (round - 1);
  if (teamsInRound === 16) return "Round of 16";
  if (teamsInRound === 8) return "Quarter-finals";
  if (teamsInRound === 4) return "Semi-finals";
  return `Round ${round}`;
}

export function getKnockoutTeamStatus(
  tournament: Tournament,
  teamIds: readonly string[],
): KnockoutTeamStatus | null {
  if (teamIds.length === 0) return null;
  let wasEliminated = false;

  for (const stage of tournament.stages.filter((candidate) => candidate.type === "knockout")) {
    if (!stage.teamIds.some((teamId) => teamIds.includes(teamId))) continue;
    const stageMatches = tournament.matches.filter(
      (match) => match.stageId === stage.id,
    );
    const bracketMatches = stageMatches.filter(
      (match) => match.bracketPosition !== "third-place",
    );
    if (bracketMatches.length === 0) continue;

    const finalRound = Math.max(...bracketMatches.map((match) => match.round));
    const thirdPlaceMatches = stageMatches.filter(
      (match) => match.bracketPosition === "third-place",
    );
    if (
      thirdPlaceMatches.some(
        (match) =>
          (match.homeTeamId !== null && teamIds.includes(match.homeTeamId)) ||
          (match.awayTeamId !== null && teamIds.includes(match.awayTeamId)),
      )
    ) {
      return "third-place";
    }

    for (const match of bracketMatches) {
      const result = getKnockoutTieResult(tournament.matches, match.id);
      if (!result || !teamIds.includes(result.loserTeamId)) continue;
      if (match.round === finalRound - 1 && thirdPlaceMatches.length > 0) {
        return "third-place";
      }
      if (match.round < finalRound) wasEliminated = true;
    }
  }

  return wasEliminated ? "eliminated" : null;
}

export function getKnockoutEliminationRoundLabel(
  tournament: Tournament,
  teamIds: readonly string[],
): string | null {
  if (teamIds.length === 0) return null;

  for (const stage of tournament.stages.filter((candidate) => candidate.type === "knockout")) {
    const stageMatches = tournament.matches.filter(
      (match) => match.stageId === stage.id,
    );
    const bracketMatches = stageMatches.filter(
      (match) => match.bracketPosition !== "third-place",
    );
    if (bracketMatches.length === 0) continue;

    const finalRound = Math.max(...bracketMatches.map((match) => match.round));
    const hasThirdPlaceMatch = stageMatches.some(
      (match) => match.bracketPosition === "third-place",
    );
    for (const match of bracketMatches) {
      const result = getKnockoutTieResult(tournament.matches, match.id);
      if (
        !result ||
        !teamIds.includes(result.loserTeamId) ||
        match.round >= finalRound ||
        (hasThirdPlaceMatch && match.round === finalRound - 1)
      ) {
        continue;
      }

      return getKnockoutRoundLabel(stage.teamIds.length, match.round, finalRound);
    }
  }

  return null;
}

export function getKnockoutQualificationStatus(
  tournament: Tournament,
  teamIds: readonly string[],
): KnockoutQualificationStatus {
  if (
    tournament.format !== "league-knockout" &&
    tournament.format !== "groups-knockout"
  ) {
    return "pending";
  }
  const knockoutStage = tournament.stages.find((stage) => stage.type === "knockout");
  if (!knockoutStage) return "pending";
  return knockoutStage.teamIds.some((teamId) => teamIds.includes(teamId))
    ? "qualified"
    : "not-qualified";
}

export function isTournamentComplete(tournament: Tournament): boolean {
  if (
    tournament.matches.length === 0 ||
    !tournament.matches.every(
      (match) => match.status === "played" || match.status === "walkover",
    )
  ) {
    return false;
  }

  if (
    tournament.format === "league-knockout" ||
    tournament.format === "groups-knockout"
  ) {
    const knockoutStageIds = new Set(
      tournament.stages
        .filter((stage) => stage.type === "knockout")
        .map((stage) => stage.id),
    );
    return tournament.matches.some((match) => knockoutStageIds.has(match.stageId));
  }

  return true;
}

export function getTournamentWinner(tournament: Tournament): Team | undefined {
  const knockoutStage = tournament.stages
    .slice()
    .reverse()
    .find((stage) => stage.type === "knockout");
  if (knockoutStage) {
    const bracketMatches = tournament.matches.filter(
      (match) =>
        match.stageId === knockoutStage.id && match.bracketPosition !== "third-place",
    );
    if (bracketMatches.length === 0) return undefined;
    const finalRound = Math.max(...bracketMatches.map((match) => match.round));
    const finalMatch = bracketMatches.find((match) => match.round === finalRound);
    const winnerId = finalMatch
      ? getKnockoutTieResult(tournament.matches, finalMatch.id)?.winnerTeamId
      : undefined;
    return tournament.teams.find((team) => team.id === winnerId);
  }

  const leagueStage = tournament.stages.find((stage) => stage.type === "league");
  if (!leagueStage || tournament.format !== "league") return undefined;
  const leader = calculateLeagueStandings(
    tournament.teams.filter((team) => leagueStage.teamIds.includes(team.id)),
    tournament.matches.filter((match) => match.stageId === leagueStage.id),
    tournament.settings.points,
    tournament.settings.tiebreakers,
  )[0];
  return tournament.teams.find((team) => team.id === leader?.teamId);
}

export function getTournamentRunnerUp(tournament: Tournament): Team | undefined {
  const knockoutStage = tournament.stages
    .slice()
    .reverse()
    .find((stage) => stage.type === "knockout");
  if (!knockoutStage) return undefined;
  const bracketMatches = tournament.matches.filter(
    (match) =>
      match.stageId === knockoutStage.id && match.bracketPosition !== "third-place",
  );
  if (bracketMatches.length === 0) return undefined;
  const finalRound = Math.max(...bracketMatches.map((match) => match.round));
  const finalMatch = bracketMatches.find((match) => match.round === finalRound);
  const runnerUpId = finalMatch
    ? getKnockoutTieResult(tournament.matches, finalMatch.id)?.loserTeamId
    : undefined;
  return tournament.teams.find((team) => team.id === runnerUpId);
}

export function getThirdPlaceWinner(tournament: Tournament): Team | undefined {
  const thirdPlaceMatch = tournament.matches.find(
    (match) => match.bracketPosition === "third-place",
  );
  const winnerId = thirdPlaceMatch
    ? getKnockoutTieResult(tournament.matches, thirdPlaceMatch.id)?.winnerTeamId
    : undefined;
  return tournament.teams.find((team) => team.id === winnerId);
}

export function getKnockoutTieResult(
  matches: readonly Match[],
  matchId: string,
): { winnerTeamId: string; loserTeamId: string } | undefined {
  const sourceMatch = matches.find((match) => match.id === matchId);
  if (!sourceMatch) return undefined;

  const tieMatches = matches.filter((match) => {
    if (
      match.stageId !== sourceMatch.stageId ||
      match.round !== sourceMatch.round ||
      match.bracketPosition !== sourceMatch.bracketPosition
    ) {
      return false;
    }
    if (sourceMatch.bracketPosition === "third-place") return true;
    if (sourceMatch.bracketTie !== undefined) {
      return match.bracketTie === sourceMatch.bracketTie;
    }
    return match.id === sourceMatch.id;
  });
  if (
    tieMatches.length === 0 ||
    tieMatches.some((match) => match.status !== "played" && match.status !== "walkover")
  ) {
    return undefined;
  }

  const totals = new Map<string, number>();
  for (const match of tieMatches) {
    if (match.homeTeamId === null || match.awayTeamId === null) {
      return undefined;
    }
    if (match.homeScore === null || match.awayScore === null) return undefined;
    totals.set(match.homeTeamId, (totals.get(match.homeTeamId) ?? 0) + match.homeScore);
    totals.set(match.awayTeamId, (totals.get(match.awayTeamId) ?? 0) + match.awayScore);
  }

  const teamTotals = [...totals.entries()].sort((first, second) => second[1] - first[1]);
  if (teamTotals.length !== 2 || teamTotals[0][1] === teamTotals[1][1]) return undefined;
  return {
    winnerTeamId: teamTotals[0][0],
    loserTeamId: teamTotals[1][0],
  };
}

export function isKnockoutMatchLocked(
  tournament: Tournament,
  matchId: string,
): boolean {
  const match = tournament.matches.find((candidate) => candidate.id === matchId);
  if (!match || tournament.stages.find((stage) => stage.id === match.stageId)?.type !== "knockout") {
    return false;
  }
  const stageMatches = tournament.matches.filter(
    (candidate) => candidate.stageId === match.stageId,
  );
  const bracketMatches = stageMatches.filter(
    (candidate) => candidate.bracketPosition !== "third-place",
  );
  if (match.bracketPosition === "third-place") {
    const finalRound = Math.max(...bracketMatches.map((candidate) => candidate.round));
    return bracketMatches.some(
      (candidate) => candidate.round === finalRound && candidate.status === "played",
    );
  }
  if (bracketMatches.some((candidate) => candidate.round > match.round && candidate.status === "played")) {
    return true;
  }
  const roundMatches = bracketMatches.filter((candidate) => candidate.round === match.round);
  return (
    match.status === "played" &&
    roundMatches.every(
      (candidate) => candidate.status === "played" || candidate.status === "walkover",
    )
  );
}

export function clearTournamentFixtures(
  tournament: Tournament,
  scope: "all" | "knockout",
): Tournament {
  if (scope === "all") {
    return {
      ...tournament,
      fixturesLocked: false,
      status: "setup",
      stages: [],
      matches: [],
    };
  }

  const knockoutStageIds = new Set(
    tournament.stages
      .filter((stage) => stage.type === "knockout")
      .map((stage) => stage.id),
  );
  if (knockoutStageIds.size === 0) return tournament;

  return {
    ...tournament,
    fixturesLocked: true,
    status: "running",
    stages: tournament.stages.filter((stage) => !knockoutStageIds.has(stage.id)),
    matches: tournament.matches.filter((match) => !knockoutStageIds.has(match.stageId)),
  };
}

export function areFinalistsSet(tournament: Tournament): boolean {
  for (const stage of tournament.stages.filter((item) => item.type === "knockout")) {
    const bracketMatches = tournament.matches.filter(
      (match) => match.stageId === stage.id && match.bracketPosition !== "third-place",
    );
    if (bracketMatches.length === 0) continue;
    const finalRound = Math.max(...bracketMatches.map((match) => match.round));
    if (
      bracketMatches.some(
        (match) =>
          match.round === finalRound && match.homeTeamId !== null && match.awayTeamId !== null,
      )
    ) {
      return true;
    }
  }
  return false;
}

export function isSupportedKnockoutTeamCount(teamCount: number): boolean {
  return [2, 4, 8, 16].includes(teamCount);
}

export function getLeagueKnockoutQualificationCount(teamCount: number): 2 | 4 | 8 {
  if (teamCount < 4) return 2;
  return teamCount < 10 ? 4 : 8;
}

export function getGroupTeamsPerGroup(tournament: Tournament): number {
  const groupCount = tournament.settings.groups?.count ?? 2;
  const configuredSize = tournament.settings.groups?.teamsPerGroup;
  if (configuredSize !== undefined) return configuredSize;
  if (tournament.teams.length > 0 && tournament.teams.length % groupCount === 0) {
    return tournament.teams.length / groupCount;
  }
  return 4;
}

export function getGroupTournamentConfigurationError(
  tournament: Tournament,
): string | null {
  const groupCount = tournament.settings.groups?.count ?? 2;
  const teamsPerGroup = getGroupTeamsPerGroup(tournament);
  const advancingPerGroup = tournament.settings.qualification?.count ?? 2;

  if (![2, 4, 8].includes(groupCount)) {
    return "Choose 2, 4, or 8 groups so the knockout can have 4 or 8 teams.";
  }
  if (!Number.isInteger(teamsPerGroup) || teamsPerGroup < 2) {
    return "Each group must have at least 2 teams.";
  }
  if (groupCount * teamsPerGroup > MAX_BRACKET_TEAMS) {
    return `Groups can contain no more than ${MAX_BRACKET_TEAMS} teams in total.`;
  }
  const requiredTeamCount = groupCount * teamsPerGroup;
  if (tournament.teams.length !== requiredTeamCount) {
    return `This setup needs exactly ${requiredTeamCount} teams (${teamsPerGroup} per group across ${groupCount} groups); you have ${tournament.teams.length}.`;
  }
  if (
    !Number.isInteger(advancingPerGroup) ||
    advancingPerGroup < 1 ||
    advancingPerGroup > teamsPerGroup
  ) {
    return "The number advancing from each group must be between 1 and the group size.";
  }
  const totalQualifiers = groupCount * advancingPerGroup;
  if (totalQualifiers !== 4 && totalQualifiers !== 8) {
    return "Groups must send exactly 4 teams to the semifinals or 8 teams to the quarter-finals.";
  }
  if (tournament.settings.groups?.split === "manual") {
    const assignments = tournament.settings.groups.assignments ?? {};
    const groupSizes = Array.from({ length: groupCount }, () => 0);
    for (const team of tournament.teams) {
      const groupIndex = assignments[team.id];
      if (!Number.isInteger(groupIndex) || groupIndex < 0 || groupIndex >= groupCount) {
        return "Assign every team to a group before generating fixtures.";
      }
      groupSizes[groupIndex] += 1;
    }
    if (groupSizes.some((size) => size !== teamsPerGroup)) {
      return `Assign exactly ${teamsPerGroup} teams to every group.`;
    }
  }
  return null;
}

function createStageId(): string {
  return crypto.randomUUID();
}

function createKnockoutStage(
  stageId: string,
  teamIds: readonly string[],
  allowByes = false,
  manualPairs?: readonly (readonly [string, string])[],
  legs: 1 | 2 = 1,
): TournamentSchedule {
  if (teamIds.length < 2 || teamIds.length > 64) {
    throw new RangeError("Knockout tournaments require between 2 and 64 teams.");
  }
  if (!allowByes && !isSupportedKnockoutTeamCount(teamIds.length)) {
    throw new RangeError("Knockout tournaments require exactly 2, 4, 8, or 16 teams.");
  }
  if (new Set(teamIds).size !== teamIds.length) {
    throw new Error("Knockout team IDs must be unique.");
  }
  if (manualPairs) {
    const pairedTeamIds = manualPairs.flat();
    if (
      manualPairs.length !== teamIds.length / 2 ||
      pairedTeamIds.length !== teamIds.length ||
      new Set(pairedTeamIds).size !== teamIds.length ||
      teamIds.some((teamId) => !pairedTeamIds.includes(teamId))
    ) {
      throw new Error("Manual knockout draws must pair every team exactly once.");
    }
  }

  let bracketSize = 1;
  while (bracketSize < teamIds.length) bracketSize *= 2;

  let seedOrder = [1, 2];
  while (seedOrder.length < bracketSize) {
    const nextSize = seedOrder.length * 2;
    seedOrder = seedOrder.flatMap((seed) => [seed, nextSize + 1 - seed]);
  }

  const slots = seedOrder.map((seed) => teamIds[seed - 1] ?? null);
  const rounds = Math.log2(bracketSize);
  const matches: Match[] = [];

  for (let round = 1; round <= rounds; round += 1) {
    const matchCount = bracketSize / 2 ** round;
    for (let index = 0; index < matchCount; index += 1) {
      const isFirstRound = round === 1;
      const homeTeamId = isFirstRound
        ? manualPairs?.[index]?.[0] ?? slots[index * 2]
        : null;
      const awayTeamId = isFirstRound
        ? manualPairs?.[index]?.[1] ?? slots[index * 2 + 1]
        : null;
      const hasBye = isFirstRound && (homeTeamId === null) !== (awayTeamId === null);
      const tieNumber = index + 1;
      const legCount = hasBye || round === rounds ? 1 : legs;
      for (let legIndex = 0; legIndex < legCount; legIndex += 1) {
        const leg = (legIndex + 1) as 1 | 2;
        const isSecondLeg = leg === 2;
        matches.push({
          id: `${stageId}-ko-r${round}-m${tieNumber}${isSecondLeg ? "-leg2" : ""}`,
          stageId,
          round,
          homeTeamId: isSecondLeg ? awayTeamId : homeTeamId,
          awayTeamId: isSecondLeg ? homeTeamId : awayTeamId,
          status: hasBye ? "walkover" : "scheduled",
          homeScore: null,
          awayScore: null,
          ...(legCount === 2 ? { leg } : {}),
          bracketTie: tieNumber,
        });
      }
    }
  }

  const semifinalMatches = matches.filter(
    (match) => match.round === rounds - 1 && match.status !== "walkover",
  );
  const semifinalTies = new Set(
    semifinalMatches.map((match) => match.bracketTie ?? match.id),
  );
  if (semifinalTies.size === 2) {
    matches.push({
      id: `${stageId}-ko-third-place`,
      stageId,
      round: rounds,
      homeTeamId: null,
      awayTeamId: null,
      status: "scheduled",
      homeScore: null,
      awayScore: null,
      bracketPosition: "third-place",
    });
  }

  for (const match of matches.filter((candidate) => candidate.round === 1 && candidate.status === "walkover")) {
    const nextMatch = matches.find(
      (candidate) =>
        candidate.round === 2 &&
        candidate.id === `${stageId}-ko-r2-m${Math.ceil(Number(match.id.split("-m").pop()) / 2)}`,
    );
    if (!nextMatch) continue;
    const matchNumber = Number(match.id.split("-m").pop());
    if (matchNumber % 2 === 1) nextMatch.homeTeamId = match.homeTeamId ?? match.awayTeamId;
    else nextMatch.awayTeamId = match.homeTeamId ?? match.awayTeamId;
  }

  return {
    stages: [{ id: stageId, type: "knockout", teamIds: [...teamIds] }],
    matches,
  };
}

function createLeagueStage(
  stageId: string,
  teamIds: readonly string[],
  legs: 1 | 2,
  type: "league" | "group",
  groupName?: string,
): TournamentSchedule {
  if (teamIds.length === 2) {
    const matches: Match[] = Array.from({ length: legs }, (_, index) => {
      const leg = (index + 1) as 1 | 2;
      const homeTeamId = leg === 1 ? teamIds[0] : teamIds[1];
      const awayTeamId = leg === 1 ? teamIds[1] : teamIds[0];
      return {
        id: `${stageId}-league-leg${leg}-match1`,
        stageId,
        round: leg,
        homeTeamId,
        awayTeamId,
        status: "scheduled",
        homeScore: null,
        awayScore: null,
        leg,
      };
    });
    return {
      stages: [{ id: stageId, type, teamIds: [...teamIds], ...(groupName ? { groupName } : {}) }],
      matches,
    };
  }

  const schedule = generateRoundRobinFixtures({ stageId, teamIds, legs });
  return {
    stages: [{ id: stageId, type, teamIds: [...teamIds], ...(groupName ? { groupName } : {}) }],
    matches: schedule.matches,
  };
}

function createGroupSchedule(tournament: Tournament): TournamentSchedule {
  const configurationError = getGroupTournamentConfigurationError(tournament);
  if (configurationError) throw new RangeError(configurationError);

  const groupCount = tournament.settings.groups?.count ?? 2;
  const teamsPerGroup = getGroupTeamsPerGroup(tournament);

  const teamIds = tournament.teams.map((team) => team.id);
  const groups = Array.from({ length: groupCount }, () => [] as string[]);
  if (tournament.settings.groups?.split === "manual") {
    const assignments = tournament.settings.groups.assignments ?? {};
    for (const teamId of teamIds) groups[assignments[teamId]].push(teamId);
  } else {
    const splitIds = [...teamIds];
    for (let index = splitIds.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      [splitIds[index], splitIds[swapIndex]] = [splitIds[swapIndex], splitIds[index]];
    }
    splitIds.forEach((teamId, index) => groups[Math.floor(index / teamsPerGroup)].push(teamId));
  }

  return groups.reduce<TournamentSchedule>(
    (schedule, groupTeamIds, index) => {
      const stageId = createStageId();
      const groupName = `Group ${String.fromCharCode(65 + index)}`;
      const groupSchedule = createLeagueStage(
        stageId,
        groupTeamIds,
        tournament.settings.leagueLegs,
        "group",
        groupName,
      );
      schedule.stages.push(...groupSchedule.stages);
      schedule.matches.push(...groupSchedule.matches);
      return schedule;
    },
    { stages: [], matches: [] },
  );
}

export function generateInitialTournamentSchedule(
  tournament: Tournament,
  options: TournamentScheduleOptions = {},
): TournamentSchedule {
  if (
    (tournament.format === "knockout" || tournament.format === "groups-knockout") &&
    tournament.teams.length > MAX_BRACKET_TEAMS
  ) {
    throw new RangeError(
      `This tournament format supports no more than ${MAX_BRACKET_TEAMS} teams.`,
    );
  }
  const teamIds = tournament.teams.map((team) => team.id);
  if (tournament.format === "knockout") {
    const drawTeamIds = [...teamIds];
    if (options.knockoutDrawMode === "random") {
      for (let index = drawTeamIds.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [drawTeamIds[index], drawTeamIds[swapIndex]] = [
          drawTeamIds[swapIndex],
          drawTeamIds[index],
        ];
      }
    }
    return createKnockoutStage(
      createStageId(),
      drawTeamIds,
      false,
      options.knockoutDrawMode === "manual" ? options.manualKnockoutPairs : undefined,
    );
  }
  if (tournament.format === "groups-knockout") {
    return createGroupSchedule(tournament);
  }

  if (tournament.format === "league" || tournament.format === "league-knockout") {
    return createLeagueStage(
      createStageId(),
      teamIds,
      tournament.settings.leagueLegs,
      "league",
    );
  }

  const unsupportedFormat: TournamentFormat = tournament.format;
  throw new Error(`Unsupported tournament format: ${unsupportedFormat}`);
}

export function generateTournamentPlayoffs(
  tournament: Tournament,
): TournamentSchedule | null {
  if (tournament.stages.some((stage) => stage.type === "knockout")) return null;

  const groupStages = tournament.stages.filter((stage) => stage.type === "group");
  let qualifiedTeamIds: string[];

  if (tournament.format === "league-knockout") {
    const leagueStage = tournament.stages.find((stage) => stage.type === "league");
    if (!leagueStage) return null;
    const stageMatches = tournament.matches.filter((match) => match.stageId === leagueStage.id);
    if (stageMatches.some((match) => match.status !== "played")) return null;

    const standings = calculateLeagueStandings(
      tournament.teams.filter((team) => leagueStage.teamIds.includes(team.id)),
      stageMatches,
      tournament.settings.points,
      tournament.settings.tiebreakers,
    );
    const qualificationCount = getLeagueKnockoutQualificationCount(leagueStage.teamIds.length);
    qualifiedTeamIds = standings.slice(0, Math.min(qualificationCount, standings.length)).map(({ teamId }) => teamId);
  } else if (tournament.format === "groups-knockout") {
    if (groupStages.length < 2) return null;
    const groupStandings = groupStages.map((stage) => {
      const stageMatches = tournament.matches.filter((match) => match.stageId === stage.id);
      if (stageMatches.some((match) => match.status !== "played")) return null;
      return calculateLeagueStandings(
        tournament.teams.filter((team) => stage.teamIds.includes(team.id)),
        stageMatches,
        tournament.settings.points,
        tournament.settings.tiebreakers,
      );
    });
    if (groupStandings.some((standings) => standings === null)) return null;
    const perGroupCount = tournament.settings.qualification?.count ?? 2;
    const rankings = groupStandings as NonNullable<(typeof groupStandings)[number]>[];
    qualifiedTeamIds = [];
    for (let rank = 0; rank < perGroupCount; rank += 1) {
      for (const standings of rankings) {
        const team = standings[rank];
        if (team) qualifiedTeamIds.push(team.teamId);
      }
    }
    if (
      qualifiedTeamIds.length !== groupStages.length * perGroupCount ||
      (qualifiedTeamIds.length !== 4 && qualifiedTeamIds.length !== 8)
    ) {
      return null;
    }
  } else {
    return null;
  }

  if (qualifiedTeamIds.length < 2) return null;
  const schedule = createKnockoutStage(
    createStageId(),
    qualifiedTeamIds,
    true,
    undefined,
    tournament.settings.knockout?.legs ?? 1,
  );
  if (tournament.format === "groups-knockout") {
    const groupByTeam = new Map(
      groupStages.flatMap((stage) => stage.teamIds.map((teamId) => [teamId, stage.id] as const)),
    );
    if (
      schedule.matches.some(
        (match) =>
          match.round === 1 &&
          groupByTeam.get(match.homeTeamId ?? "") ===
            groupByTeam.get(match.awayTeamId ?? ""),
      )
    ) {
      return null;
    }
  }
  return schedule;
}
