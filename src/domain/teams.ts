import type { Team } from "./tournament";

function normalizeTeamName(name: string): string {
  return name.trim().toLowerCase();
}

export function isDuplicateTeamName(
  teams: readonly Team[],
  name: string,
  exceptTeamId?: string,
): boolean {
  const normalizedName = normalizeTeamName(name);
  return teams.some(
    (team) => team.id !== exceptTeamId && normalizeTeamName(team.name) === normalizedName,
  );
}

export function selectUniqueTeamNames(
  existingTeams: readonly Team[],
  candidateNames: readonly string[],
): { names: string[]; duplicateCount: number } {
  const knownNames = new Set(existingTeams.map((team) => normalizeTeamName(team.name)));
  const names: string[] = [];
  let duplicateCount = 0;

  for (const candidate of candidateNames) {
    const name = candidate.trim();
    if (!name) continue;

    const normalizedName = normalizeTeamName(name);
    if (knownNames.has(normalizedName)) {
      duplicateCount += 1;
      continue;
    }

    knownNames.add(normalizedName);
    names.push(name);
  }

  return { names, duplicateCount };
}
