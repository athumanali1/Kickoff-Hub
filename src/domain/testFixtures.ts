import type { Match, Tournament } from "./tournament";
import { getKnockoutTieResult, isTournamentComplete } from "./tournamentFormats";

function getKnockoutMatchNumber(match: Match): number | null {
  const address = match.id.match(/-ko-r\d+-m(\d+)(?:-leg2)?$/);
  return address ? Number(address[1]) : null;
}

export function autoFillFixtureScores(tournament: Tournament): Tournament {
  const matches = tournament.matches.map((match) => ({ ...match }));
  let scoreIndex = 0;

  for (const stage of tournament.stages) {
    if (stage.type !== "knockout") {
      for (const match of matches.filter((candidate) => candidate.stageId === stage.id)) {
        if (match.status === "walkover") continue;
        match.status = "played";
        match.homeScore = 2 + (scoreIndex % 3);
        match.awayScore = scoreIndex % 2;
        scoreIndex += 1;
      }
      continue;
    }

    const bracketMatches = matches.filter(
      (match) => match.stageId === stage.id && match.bracketPosition !== "third-place",
    );
    if (bracketMatches.length === 0) continue;
    const finalRound = Math.max(...bracketMatches.map((match) => match.round));
    const rounds = [...new Set(bracketMatches.map((match) => match.round))].sort(
      (a, b) => a - b,
    );

    for (const round of rounds) {
      if (round >= finalRound) continue;
      const roundMatches = matches
        .filter(
          (match) =>
            match.stageId === stage.id &&
            match.round === round &&
            match.bracketPosition !== "third-place",
        )
        .sort((first, second) => (getKnockoutMatchNumber(first) ?? 0) - (getKnockoutMatchNumber(second) ?? 0));

      const ties = new Map<string, Match[]>();
      for (const match of roundMatches) {
        const tieKey = match.bracketTie === undefined ? match.id : String(match.bracketTie);
        const tie = ties.get(tieKey) ?? [];
        tie.push(match);
        ties.set(tieKey, tie);
      }

      for (const tieMatches of ties.values()) {
        if (
          tieMatches.some(
            (match) =>
              match.status === "walkover" ||
              match.homeTeamId === null ||
              match.awayTeamId === null,
          )
        ) {
          continue;
        }

        const tieNumber = tieMatches[0].bracketTie ?? getKnockoutMatchNumber(tieMatches[0]);
        if (tieNumber === null || tieNumber === undefined) continue;
        for (const match of tieMatches) {
          match.status = "played";
          if (tieMatches.length > 1) {
            match.homeScore = match.leg === 2 ? 1 : 2;
            match.awayScore = 0;
          } else {
            match.homeScore = 2 + (scoreIndex % 3);
            match.awayScore = scoreIndex % 2;
            scoreIndex += 1;
          }
        }

        const tieResult = getKnockoutTieResult(matches, tieMatches[0].id);
        if (!tieResult) continue;

        const nextRound = round + 1;
        const nextTieNumber = Math.ceil(tieNumber / 2);
        const winnerAdvancesHome = tieNumber % 2 === 1;
        for (const nextMatch of matches.filter(
          (match) =>
            match.stageId === stage.id &&
            match.round === nextRound &&
            match.bracketPosition !== "third-place" &&
            (match.bracketTie === nextTieNumber ||
              getKnockoutMatchNumber(match) === nextTieNumber),
        )) {
          const isSecondLeg = nextMatch.leg === 2;
          if (winnerAdvancesHome) {
            if (isSecondLeg) nextMatch.awayTeamId = tieResult.winnerTeamId;
            else nextMatch.homeTeamId = tieResult.winnerTeamId;
          } else if (isSecondLeg) {
            nextMatch.homeTeamId = tieResult.winnerTeamId;
          } else {
            nextMatch.awayTeamId = tieResult.winnerTeamId;
          }
        }

        if (round === finalRound - 1) {
          for (const thirdPlaceMatch of matches.filter(
            (match) =>
              match.stageId === stage.id && match.bracketPosition === "third-place",
          )) {
            if (tieNumber % 2 === 1) thirdPlaceMatch.homeTeamId = tieResult.loserTeamId;
            else thirdPlaceMatch.awayTeamId = tieResult.loserTeamId;
          }
        }
      }
    }
  }

  const updatedTournament = { ...tournament, matches };
  return {
    ...updatedTournament,
    status: isTournamentComplete(updatedTournament) ? "finished" : "running",
  };
}
