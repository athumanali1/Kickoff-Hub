import { describe, expect, it } from "vitest";
import { LocalStorageTeamLibraryRepository } from "./LocalStorageTeamLibraryRepository";

function createStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
}

describe("LocalStorageTeamLibraryRepository", () => {
  it("saves and reloads the team library", async () => {
    const repository = new LocalStorageTeamLibraryRepository(createStorage());
    const teams = [
      { id: "team-1", name: "Harbor United", gamerName: "Alex", platform: "PC" },
    ];

    await repository.saveAll(teams);

    await expect(repository.loadAll()).resolves.toEqual(teams);
  });

  it("rejects malformed saved data", async () => {
    const storage = createStorage();
    storage.setItem("kickoff-hub:team-library:v1", JSON.stringify([{ name: "Missing ID" }]));
    const repository = new LocalStorageTeamLibraryRepository(storage);

    await expect(repository.loadAll()).rejects.toThrow("Saved team library data is invalid.");
  });
});
