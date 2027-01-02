/**
 * Unit tests for the sidebar grouping model. Pure data; no network.
 */
import { buildSidebar, folderIdsInOrder, folderNameFor, sortTopics } from "../../src/lib/sidebar-model";
import { Folder, EVERYTHING_TOPIC_ID, Topic } from "../../src/lib/botsitter-contract";

function topic(overrides: Partial<Topic> & { id: string }): Topic {
  return {
    name: overrides.name ?? overrides.id,
    folder_id: overrides.folder_id ?? null,
    archived_at: overrides.archived_at ?? null,
    created_at: overrides.created_at ?? "2026-12-01T09:00:00.000Z",
    last_activity_at: overrides.last_activity_at ?? "2026-12-01T09:00:00.000Z",
    ...overrides,
  };
}

const folders: Folder[] = [
  { id: "folder-b", name: "Home", order: 1 },
  { id: "folder-a", name: "Work", order: 0 },
];

describe("buildSidebar", () => {
  const topics: Topic[] = [
    topic({ id: EVERYTHING_TOPIC_ID, name: "everything", last_activity_at: "2027-01-01T00:00:00.000Z" }),
    topic({ id: "work-old", name: "Work old", folder_id: "folder-a", last_activity_at: "2026-12-10T00:00:00.000Z" }),
    topic({ id: "work-new", name: "Work new", folder_id: "folder-a", last_activity_at: "2026-12-20T00:00:00.000Z" }),
    topic({ id: "home-one", name: "Home one", folder_id: "folder-b", last_activity_at: "2026-12-15T00:00:00.000Z" }),
    topic({ id: "unfiled", name: "Unfiled", last_activity_at: "2026-12-12T00:00:00.000Z" }),
    topic({
      id: "archived",
      name: "Archived",
      folder_id: "folder-b",
      archived_at: "2026-12-11T00:00:00.000Z",
      last_activity_at: "2026-12-11T00:00:00.000Z",
    }),
  ];

  const model = buildSidebar(folders, topics);

  it("keeps Everything out of the folder groups", () => {
    expect(model.everything?.id).toBe(EVERYTHING_TOPIC_ID);
    expect(model.folders.flatMap((group) => group.topics).some((entry) => entry.id === EVERYTHING_TOPIC_ID)).toBe(false);
  });

  it("orders folders by their order value", () => {
    expect(model.folders.map((group) => group.folder.name)).toEqual(["Work", "Home"]);
  });

  it("orders topics inside a folder newest activity first", () => {
    expect(model.folders[0].topics.map((entry) => entry.id)).toEqual(["work-new", "work-old"]);
  });

  it("keeps unfiled active topics and archived topics separate", () => {
    expect(model.unfiled.map((entry) => entry.id)).toEqual(["unfiled"]);
    expect(model.archived.map((entry) => entry.id)).toEqual(["archived"]);
  });
});

describe("sortTopics", () => {
  it("breaks equal activity by id ascending", () => {
    const same = "2026-12-20T00:00:00.000Z";
    const sorted = sortTopics([
      topic({ id: "b", last_activity_at: same }),
      topic({ id: "a", last_activity_at: same }),
    ]);
    expect(sorted.map((entry) => entry.id)).toEqual(["a", "b"]);
  });
});

describe("folder helpers", () => {
  it("lists folder ids in contract order", () => {
    expect(folderIdsInOrder(folders)).toEqual(["folder-a", "folder-b"]);
  });

  it("resolves a topic's folder name", () => {
    expect(folderNameFor(topic({ id: "t", folder_id: "folder-a" }), folders)).toBe("Work");
    expect(folderNameFor(topic({ id: "t", folder_id: null }), folders)).toBe(null);
    expect(folderNameFor(topic({ id: EVERYTHING_TOPIC_ID }), folders)).toBe(null);
  });
});
