import type { Tournament } from "../domain/tournament";
import type { TournamentRepository } from "./TournamentRepository";
import {
  deleteAccountTournament,
  loadAccountTournaments,
  saveAccountTournament,
} from "./SharedTournamentApi";

export class AccountTournamentRepository implements TournamentRepository {
  loadAll(): Promise<Tournament[]> {
    return loadAccountTournaments();
  }

  save(tournament: Tournament): Promise<void> {
    return saveAccountTournament(tournament);
  }

  delete(id: string): Promise<void> {
    return deleteAccountTournament(id);
  }
}
