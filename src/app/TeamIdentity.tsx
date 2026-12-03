import type { Team } from "../domain/tournament";

function getTeamInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return words
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("") || "?";
}

export function TeamAvatar({ team }: { team: Pick<Team, "name" | "playerAvatarUrl"> }) {
  return (
    <span className="team-avatar" aria-hidden="true">
      {team.playerAvatarUrl ? (
        <img src={team.playerAvatarUrl} alt="" loading="lazy" decoding="async" />
      ) : (
        getTeamInitials(team.name)
      )}
    </span>
  );
}

export default function TeamIdentity({
  team,
  name,
}: {
  team?: Pick<Team, "name" | "playerAvatarUrl">;
  name: string;
}) {
  return (
    <span className="team-identity">
      {team && <TeamAvatar team={team} />}
      <span>{name}</span>
    </span>
  );
}
