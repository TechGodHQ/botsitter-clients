import { EVERYTHING_TOPIC_ID, Folder, Topic } from "./botsitter-contract";

export interface FolderGroup {
  folder: Folder;
  topics: Topic[];
}

export interface SidebarModel {
  everything: Topic | null;
  folders: FolderGroup[];
  unfiled: Topic[];
  archived: Topic[];
}

function activityMs(topic: Topic): number {
  const parsed = Date.parse(topic.last_activity_at);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Newest activity first, id as the contract's tiebreaker. */
export function sortTopics(topics: Topic[]): Topic[] {
  return [...topics].sort((a, b) => {
    const delta = activityMs(b) - activityMs(a);
    if (delta !== 0) return delta;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function orderedFolders(folders: Folder[]): Folder[] {
  return [...folders].sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function folderIdsInOrder(folders: Folder[]): string[] {
  return orderedFolders(folders).map((folder) => folder.id);
}

/**
 * Contract topic_list order is everything first, then last_activity_at
 * descending. The sidebar keeps that order inside folders and for unfiled
 * topics, and splits archived topics out so they can be restored.
 */
export function buildSidebar(folders: Folder[], topics: Topic[]): SidebarModel {
  const everything = topics.find((topic) => topic.id === EVERYTHING_TOPIC_ID) ?? null;
  const ordinary = topics.filter((topic) => topic.id !== EVERYTHING_TOPIC_ID);
  const active = ordinary.filter((topic) => !topic.archived_at);
  const archived = sortTopics(ordinary.filter((topic) => Boolean(topic.archived_at)));

  const groups = orderedFolders(folders).map((folder) => ({
    folder,
    topics: sortTopics(active.filter((topic) => topic.folder_id === folder.id)),
  }));

  return {
    everything,
    folders: groups,
    unfiled: sortTopics(active.filter((topic) => topic.folder_id === null)),
    archived,
  };
}

export function folderNameFor(topic: Topic, folders: Folder[]): string | null {
  if (topic.id === EVERYTHING_TOPIC_ID) return null;
  if (topic.folder_id === null) return null;
  return folders.find((folder) => folder.id === topic.folder_id)?.name ?? null;
}
