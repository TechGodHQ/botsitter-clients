/**
 * Temporary contract adapter for the BotSitter Clients sidebar.
 *
 * botsitter@9ab7c538 publishes docs/contract.md for the topic, folder, task,
 * message and question operations, but its generated TypeScript client
 * (generated/ts-client/index.ts) currently exposes only `botsitter_info`
 * because api/operations.yaml declares only that operation. The generated
 * topic client lands with BOTSITTER-3.
 *
 * Until then this module mirrors only the folder and topic operations that
 * docs/contract.md §3.1 and §3.2 declare, with no invented operation and no
 * second operation list. Replace it with the generated client when the
 * backend ships those operations. It never holds a service key: every URL
 * goes through the gateway, which owns the credential.
 */
import { BOTSITTER_SERVICE, serviceApiBaseUrl } from "./gateway";

export interface Folder {
  id: string;
  name: string;
  order: number;
}

export interface Topic {
  id: string;
  name: string;
  folder_id: string | null;
  archived_at: string | null;
  created_at: string;
  last_activity_at: string;
}

/** The built-in topic every BotSitter instance carries (contract §2.3). */
export const EVERYTHING_TOPIC_ID = "00000000-0000-0000-0000-000000000001";

export class BotsitterApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly field: string | null;

  constructor(status: number, code: string, message: string, field: string | null) {
    super(message);
    this.name = "BotsitterApiError";
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

let keyCounter = 0;

/** Visible ASCII idempotency key, unique per write in this client session. */
export function mutationKey(): string {
  keyCounter += 1;
  return `ui-${Date.now().toString(36)}-${keyCounter}-${Math.random().toString(36).slice(2, 10)}`;
}

function apiBase(): string {
  return serviceApiBaseUrl(BOTSITTER_SERVICE);
}

async function requestJson<T>(path: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${apiBase()}${path}`, {
      ...init,
      headers: { accept: "application/json", ...(init.headers ?? {}) },
    });
  } catch (error) {
    throw new BotsitterApiError(0, "network_error", (error as Error).message || "The gateway did not answer", null);
  }

  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const shape = payload as { error?: { code?: unknown; message?: unknown; field?: unknown } } | null;
    const code = typeof shape?.error?.code === "string" ? shape.error.code : `http_${response.status}`;
    const message =
      typeof shape?.error?.message === "string" ? shape.error.message : `The gateway answered HTTP ${response.status}`;
    const field = typeof shape?.error?.field === "string" ? shape.error.field : null;
    throw new BotsitterApiError(response.status, code, message, field);
  }

  return payload as T;
}

function postJson<T>(path: string, body: Record<string, unknown>): Promise<T> {
  return requestJson<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ idempotency_key: mutationKey(), ...body }),
  });
}

function encodeId(id: string): string {
  return encodeURIComponent(id);
}

export async function listFolders(): Promise<Folder[]> {
  const payload = await requestJson<{ folders: Folder[] }>("/folders", { method: "GET" });
  return payload.folders;
}

export async function createFolder(name: string): Promise<Folder> {
  return postJson<Folder>("/folders", { name });
}

export async function renameFolder(id: string, name: string): Promise<Folder> {
  return postJson<Folder>(`/folders/${encodeId(id)}/rename`, { name });
}

export async function reorderFolders(folderIds: string[]): Promise<Folder[]> {
  const payload = await postJson<{ folders: Folder[] }>("/folders/reorder", { folder_ids: folderIds });
  return payload.folders;
}

export async function deleteFolder(id: string): Promise<{ id: string }> {
  return postJson<{ id: string }>(`/folders/${encodeId(id)}/delete`, {});
}

/** Includes archived topics so the sidebar can offer the archive view. */
export async function listTopics(includeArchived = true): Promise<Topic[]> {
  const payload = await requestJson<{ topics: Topic[] }>(
    `/topics${includeArchived ? "?archived=true" : ""}`,
    { method: "GET" },
  );
  return payload.topics;
}

export async function createTopic(name: string, folderId: string | null): Promise<Topic> {
  return postJson<Topic>("/topics", folderId === null ? { name } : { name, folder_id: folderId });
}

export async function renameTopic(id: string, name: string): Promise<Topic> {
  return postJson<Topic>(`/topics/${encodeId(id)}/rename`, { name });
}

export async function moveTopic(id: string, folderId: string | null): Promise<Topic> {
  return postJson<Topic>(`/topics/${encodeId(id)}/move`, { folder_id: folderId });
}

export async function archiveTopic(id: string, archived: boolean): Promise<Topic> {
  return postJson<Topic>(`/topics/${encodeId(id)}/archive`, { archived });
}
