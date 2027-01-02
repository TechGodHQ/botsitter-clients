'use strict';

// Loopback fixture server for BotSitter clients.
//
// It is synthetic test data, never a production service. Its shapes and
// operations come from botsitter docs/contract.md (BOTSITTER-2), which is the
// backend's written contract; the fixture invents no operation the contract
// does not carry. It exists so the client can be built and tested before the
// backend's topic store ships (BOTSITTER-3).
//
// Every exposed route is in-memory. There is no credential, no network client
// and no persistence. `POST /__fixture/reset` is test-only and restores the
// seed.
//
// Run standalone:
//   node fixtures/botsitter-fixture.js            # port 9101
//   PORT=9200 node fixtures/botsitter-fixture.js

const http = require('node:http');
const crypto = require('node:crypto');

const EVERYTHING_TOPIC_ID = '00000000-0000-0000-0000-000000000001';
const MAX_MESSAGE_BYTES = 102400;
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = new Set(['working', 'needs_input', 'needs_review', 'done']);

class FixtureError extends Error {
  constructor(status, code, message, field = null, details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
    this.details = details;
  }
}

function validation(field, message) {
  return new FixtureError(422, 'validation_failed', message, field);
}

function notFound(entity) {
  return new FixtureError(404, 'not_found', `${entity} not found`);
}

function newId() {
  return crypto.randomUUID();
}

function sortById(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function newestFirst(a, b) {
  if (a.last_activity_at === b.last_activity_at) return sortById(a, b);
  return a.last_activity_at < b.last_activity_at ? 1 : -1;
}

function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

function requireKey(body) {
  const key = body.idempotency_key;
  if (typeof key !== 'string' || !/^[\x21-\x7e]{1,128}$/.test(key)) {
    throw validation('idempotency_key', 'idempotency_key must be 1-128 visible ASCII characters');
  }
  return key;
}

function requireName(value, field) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 200) {
    throw validation(field, `${field} must be 1-200 characters`);
  }
  return value;
}

function requireTitle(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 500) {
    throw validation('title', 'title must be 1-500 characters');
  }
  return value;
}

function optionalBoolean(value, field, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw validation(field, `${field} must be a boolean`);
  return value;
}

function requireBoolean(value, field) {
  if (typeof value !== 'boolean') throw validation(field, `${field} must be a boolean`);
  return value;
}

function requireAuthor(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw validation('author', 'author must be an object');
  }
  if (!isUuid(value.id)) throw validation('author', 'author.id must be a uuid');
  const name = requireName(value.name, 'author.name');
  if (value.kind !== 'person' && value.kind !== 'agent') {
    throw validation('author.kind', 'author.kind must be person or agent');
  }
  return { id: value.id, name, kind: value.kind };
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function errorJson(res, error) {
  const status = error instanceof FixtureError ? error.status : 500;
  const code = error instanceof FixtureError ? error.code : 'internal';
  const message = error instanceof FixtureError ? error.message : 'internal error';
  const field = error instanceof FixtureError ? error.field : null;
  const details = error instanceof FixtureError ? error.details : null;
  json(res, status, { error: { code, message, field, details } });
}

function readRequest(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) {
        reject(new FixtureError(413, 'body_too_large', 'request body is too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readRequest(req);
  if (!raw.trim()) throw validation('body', 'a JSON body is required');
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw validation('body', 'body must be valid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw validation('body', 'body must be a JSON object');
  }
  return { raw, body };
}

class BotsitterStore {
  constructor({ seed = true } = {}) {
    this.reset(seed);
  }

  reset(seed = true) {
    this.folders = new Map();
    this.topics = new Map();
    this.tasks = new Map();
    this.messages = [];
    this.questions = new Map();
    this.changes = [];
    this.nextCursor = 1;
    this.idempotency = new Map();
    if (seed) this.seed();
  }

  now() {
    return new Date().toISOString();
  }

  seed() {
    const folderA = '11111111-1111-4111-8111-111111111111';
    const folderB = '22222222-2222-4222-8222-222222222222';
    this.folders.set(folderA, { id: folderA, name: 'Work', order: 0 });
    this.folders.set(folderB, { id: folderB, name: 'Studio', order: 1 });

    const topic = (id, name, folderId, createdAt, activityAt, archivedAt = null) => ({
      id,
      name,
      folder_id: folderId,
      archived_at: archivedAt,
      created_at: createdAt,
      last_activity_at: activityAt,
    });
    this.topics.set(EVERYTHING_TOPIC_ID, topic(EVERYTHING_TOPIC_ID, 'everything', null, '2026-12-01T09:00:00.000Z', '2026-12-01T09:00:00.000Z'));
    this.topics.set('aaaaaaaa-0000-4000-8000-000000000001', topic('aaaaaaaa-0000-4000-8000-000000000001', 'Launch check-in', folderA, '2026-12-02T09:00:00.000Z', '2026-12-20T09:00:00.000Z'));
    this.topics.set('aaaaaaaa-0000-4000-8000-000000000002', topic('aaaaaaaa-0000-4000-8000-000000000002', 'Design notes', folderA, '2026-12-03T09:00:00.000Z', '2026-12-18T09:00:00.000Z'));
    this.topics.set('aaaaaaaa-0000-4000-8000-000000000003', topic('aaaaaaaa-0000-4000-8000-000000000003', 'Garden plan', folderB, '2026-12-04T09:00:00.000Z', '2026-12-16T09:00:00.000Z'));
    this.topics.set('aaaaaaaa-0000-4000-8000-000000000004', topic('aaaaaaaa-0000-4000-8000-000000000004', 'Reading list', null, '2026-12-05T09:00:00.000Z', '2026-12-14T09:00:00.000Z'));
    this.topics.set('aaaaaaaa-0000-4000-8000-000000000005', topic('aaaaaaaa-0000-4000-8000-000000000005', 'Old ideas', folderB, '2026-12-06T09:00:00.000Z', '2026-12-10T09:00:00.000Z', '2026-12-11T09:00:00.000Z'));

    const taskA = 'bbbbbbbb-0000-4000-8000-000000000001';
    const taskB = 'bbbbbbbb-0000-4000-8000-000000000002';
    this.tasks.set(taskA, {
      id: taskA,
      topic_id: 'aaaaaaaa-0000-4000-8000-000000000001',
      title: 'Book the room',
      urgent: false,
      important: true,
      status: 'working',
      archived_at: null,
      created_at: '2026-12-15T09:00:00.000Z',
      last_activity_at: '2026-12-19T09:00:00.000Z',
    });
    this.tasks.set(taskB, {
      id: taskB,
      topic_id: 'aaaaaaaa-0000-4000-8000-000000000003',
      title: 'Pick tomato varieties',
      urgent: false,
      important: false,
      status: 'needs_input',
      archived_at: null,
      created_at: '2026-12-16T09:00:00.000Z',
      last_activity_at: '2026-12-17T09:00:00.000Z',
    });

    this.messages.push({
      id: 'cccccccc-0000-4000-8000-000000000001',
      topic_id: 'aaaaaaaa-0000-4000-8000-000000000001',
      task_id: null,
      author: { id: 'dddddddd-0000-4000-8000-000000000001', name: 'Ada Example', kind: 'person' },
      body: 'Kickoff is at nine.',
      created_at: '2026-12-19T09:00:00.000Z',
    });

    this.questions.set('eeeeeeee-0000-4000-8000-000000000001', {
      id: 'eeeeeeee-0000-4000-8000-000000000001',
      task_id: taskB,
      author: { id: 'dddddddd-0000-4000-8000-000000000001', name: 'Ada Example', kind: 'person' },
      text: 'Which tomato should go in first?',
      choices: [
        { id: 'cherry', label: 'Cherry', description: null },
        { id: 'beefsteak', label: 'Beefsteak', description: null },
      ],
      allow_free_text: false,
      status: 'open',
      answer: null,
      created_at: '2026-12-17T09:00:00.000Z',
    });
  }

  // ---- contract views -------------------------------------------------

  folderJson(folder) {
    return { id: folder.id, name: folder.name, order: folder.order };
  }

  folderList() {
    return [...this.folders.values()]
      .sort((a, b) => (a.order === b.order ? sortById(a, b) : a.order - b.order))
      .map((folder) => this.folderJson(folder));
  }

  topicLastActivity(topic) {
    if (topic.id !== EVERYTHING_TOPIC_ID) return topic.last_activity_at;
    let latest = topic.created_at;
    for (const change of this.changes) {
      if (change.topic_id === EVERYTHING_TOPIC_ID && change.occurred_at > latest) {
        latest = change.occurred_at;
      }
    }
    return latest;
  }

  topicJson(topic) {
    return {
      id: topic.id,
      name: topic.name,
      folder_id: topic.folder_id,
      archived_at: topic.archived_at,
      created_at: topic.created_at,
      last_activity_at: this.topicLastActivity(topic),
    };
  }

  topicList(archived) {
    const topics = [...this.topics.values()].filter(
      (topic) => topic.id === EVERYTHING_TOPIC_ID || archived || !topic.archived_at,
    );
    topics.sort((a, b) => {
      if (a.id === EVERYTHING_TOPIC_ID) return -1;
      if (b.id === EVERYTHING_TOPIC_ID) return 1;
      const aActivity = this.topicLastActivity(a);
      const bActivity = this.topicLastActivity(b);
      if (aActivity === bActivity) return sortById(a, b);
      return aActivity < bActivity ? 1 : -1;
    });
    return topics.map((topic) => this.topicJson(topic));
  }

  taskJson(task) {
    return {
      id: task.id,
      topic_id: task.topic_id,
      title: task.title,
      urgent: task.urgent,
      important: task.important,
      status: task.status,
      archived_at: task.archived_at,
      created_at: task.created_at,
      last_activity_at: task.last_activity_at,
    };
  }

  messageJson(message) {
    const task = message.task_id ? this.tasks.get(message.task_id) : null;
    return {
      id: message.id,
      topic_id: task ? task.topic_id : message.topic_id,
      task_id: message.task_id,
      author: message.author,
      body: message.body,
      created_at: message.created_at,
    };
  }

  questionJson(question) {
    return {
      id: question.id,
      task_id: question.task_id,
      author: question.author,
      text: question.text,
      choices: question.choices.map((choice) => ({
        id: choice.id,
        label: choice.label,
        description: choice.description ?? null,
      })),
      allow_free_text: question.allow_free_text,
      status: question.status,
      answer: question.answer,
      created_at: question.created_at,
    };
  }

  recordChange(entityType, action, entityId, topicId, taskId, authorKind, occurredAt) {
    this.changes.push({
      cursor: this.nextCursor,
      entity_type: entityType,
      action,
      entity_id: entityId,
      topic_id: topicId ?? null,
      task_id: taskId ?? null,
      author_kind: authorKind ?? null,
      occurred_at: occurredAt,
    });
    this.nextCursor += 1;
  }

  touchTopic(topicId, occurredAt) {
    if (topicId === EVERYTHING_TOPIC_ID) return; // derived at read time
    const topic = this.topics.get(topicId);
    if (topic) topic.last_activity_at = occurredAt;
  }

  taskCounts(filtered) {
    const counts = { working: 0, needs_input: 0, needs_review: 0, done: 0 };
    for (const task of filtered) counts[task.status] += 1;
    return counts;
  }

  filterTasks(query) {
    const topicId = query.get('topic_id') || null;
    const status = query.get('status') || null;
    const archived = query.get('archived') === 'true';
    const urgent = query.has('urgent') ? query.get('urgent') === 'true' : null;
    const important = query.has('important') ? query.get('important') === 'true' : null;

    let tasks = [...this.tasks.values()];
    if (topicId) tasks = tasks.filter((task) => task.topic_id === topicId);
    if (urgent !== null) tasks = tasks.filter((task) => task.urgent === urgent);
    if (important !== null) tasks = tasks.filter((task) => task.important === important);
    if (!archived) {
      tasks = tasks.filter((task) => {
        if (task.archived_at) return false;
        const topic = this.topics.get(task.topic_id);
        return topic ? !topic.archived_at : false;
      });
    }
    const counted = tasks;
    if (status) tasks = tasks.filter((task) => task.status === status);
    return { tasks, counted, topicId };
  }

  // ---- operations -----------------------------------------------------

  createFolder(body) {
    requireKey(body);
    const name = requireName(body.name, 'name');
    const order = this.folders.size === 0 ? 0 : Math.max(...[...this.folders.values()].map((f) => f.order)) + 1;
    const folder = { id: newId(), name, order };
    this.folders.set(folder.id, folder);
    const at = this.now();
    this.recordChange('folder', 'created', folder.id, null, null, null, at);
    return this.folderJson(folder);
  }

  renameFolder(folderId, body) {
    requireKey(body);
    const name = requireName(body.name, 'name');
    const folder = this.folders.get(folderId);
    if (!folder) throw notFound('folder');
    folder.name = name;
    this.recordChange('folder', 'updated', folder.id, null, null, null, this.now());
    return this.folderJson(folder);
  }

  reorderFolders(body) {
    requireKey(body);
    if (!Array.isArray(body.folder_ids)) throw validation('folder_ids', 'folder_ids must be an array');
    const ids = body.folder_ids;
    if (ids.some((id) => !isUuid(id))) throw validation('folder_ids', 'folder_ids must be uuids');
    if (new Set(ids).size !== ids.length) throw validation('folder_ids', 'folder_ids must be unique');
    if (ids.length !== this.folders.size || ids.some((id) => !this.folders.has(id))) {
      throw validation('folder_ids', 'folder_ids must be exactly the existing folders');
    }
    const at = this.now();
    ids.forEach((id, index) => {
      const folder = this.folders.get(id);
      if (folder.order !== index) {
        folder.order = index;
        this.recordChange('folder', 'updated', id, null, null, null, at);
      }
    });
    return { folders: this.folderList() };
  }

  deleteFolder(folderId, body) {
    requireKey(body);
    const folder = this.folders.get(folderId);
    if (!folder) throw notFound('folder');
    this.folders.delete(folderId);
    const at = this.now();
    this.recordChange('folder', 'deleted', folderId, null, null, null, at);
    for (const topic of this.topics.values()) {
      if (topic.folder_id === folderId) {
        topic.folder_id = null;
        this.recordChange('topic', 'updated', topic.id, topic.id, null, null, at);
      }
    }
    return { id: folderId };
  }

  createTopic(body) {
    requireKey(body);
    const name = requireName(body.name, 'name');
    const folderId = body.folder_id === undefined ? null : body.folder_id;
    if (folderId !== null && !isUuid(folderId)) throw validation('folder_id', 'folder_id must be a uuid or null');
    if (folderId !== null && !this.folders.has(folderId)) throw notFound('folder');
    const at = this.now();
    const topic = { id: newId(), name, folder_id: folderId, archived_at: null, created_at: at, last_activity_at: at };
    this.topics.set(topic.id, topic);
    this.recordChange('topic', 'created', topic.id, topic.id, null, null, at);
    return this.topicJson(topic);
  }

  renameTopic(topicId, body) {
    requireKey(body);
    const name = requireName(body.name, 'name');
    const topic = this.topics.get(topicId);
    if (!topic) throw notFound('topic');
    if (topic.id === EVERYTHING_TOPIC_ID) throw new FixtureError(409, 'builtin_topic_immutable', 'the everything topic is immutable');
    topic.name = name;
    this.recordChange('topic', 'updated', topic.id, topic.id, null, null, this.now());
    return this.topicJson(topic);
  }

  moveTopic(topicId, body) {
    requireKey(body);
    const folderId = body.folder_id === undefined ? null : body.folder_id;
    if (folderId !== null && !isUuid(folderId)) throw validation('folder_id', 'folder_id must be a uuid or null');
    if (folderId !== null && !this.folders.has(folderId)) throw notFound('folder');
    const topic = this.topics.get(topicId);
    if (!topic) throw notFound('topic');
    if (topic.id === EVERYTHING_TOPIC_ID) throw new FixtureError(409, 'builtin_topic_immutable', 'the everything topic is immutable');
    if (topic.folder_id !== folderId) {
      topic.folder_id = folderId;
      this.recordChange('topic', 'updated', topic.id, topic.id, null, null, this.now());
    }
    return this.topicJson(topic);
  }

  archiveTopic(topicId, body) {
    requireKey(body);
    const archived = requireBoolean(body.archived, 'archived');
    const topic = this.topics.get(topicId);
    if (!topic) throw notFound('topic');
    if (topic.id === EVERYTHING_TOPIC_ID) throw new FixtureError(409, 'builtin_topic_immutable', 'the everything topic is immutable');
    if (Boolean(topic.archived_at) === archived) return this.topicJson(topic);
    const at = this.now();
    topic.archived_at = archived ? at : null;
    this.recordChange('topic', 'updated', topic.id, topic.id, null, null, at);
    return this.topicJson(topic);
  }

  createTask(body) {
    requireKey(body);
    const title = requireTitle(body.title);
    const topic = this.topics.get(body.topic_id);
    if (!topic) throw notFound('topic');
    const at = this.now();
    const task = {
      id: newId(),
      topic_id: topic.id,
      title,
      urgent: optionalBoolean(body.urgent, 'urgent', false),
      important: optionalBoolean(body.important, 'important', false),
      status: 'working',
      archived_at: null,
      created_at: at,
      last_activity_at: at,
    };
    this.tasks.set(task.id, task);
    this.touchTopic(topic.id, at);
    this.recordChange('task', 'created', task.id, topic.id, task.id, null, at);
    this.recordChange('topic', 'updated', topic.id, topic.id, null, null, at);
    return this.taskJson(task);
  }

  updateTask(taskId, body) {
    requireKey(body);
    const task = this.tasks.get(taskId);
    if (!task) throw notFound('task');
    const hasField = ['title', 'urgent', 'important', 'status', 'topic_id'].some((field) => field in body);
    if (!hasField) throw validation('body', 'at least one of title, urgent, important, status, topic_id is required');
    const at = this.now();
    let taskChanged = false;
    let activityAdvanced = false;
    if ('title' in body) {
      const title = requireTitle(body.title);
      if (title !== task.title) {
        task.title = title;
        taskChanged = true;
      }
    }
    if ('urgent' in body) {
      const urgent = requireBoolean(body.urgent, 'urgent');
      if (urgent !== task.urgent) {
        task.urgent = urgent;
        taskChanged = true;
      }
    }
    if ('important' in body) {
      const important = requireBoolean(body.important, 'important');
      if (important !== task.important) {
        task.important = important;
        taskChanged = true;
      }
    }
    if ('status' in body) {
      if (!STATUSES.has(body.status)) throw validation('status', 'status must be working, needs_input, needs_review or done');
      if (task.status !== body.status) {
        task.status = body.status;
        taskChanged = true;
        activityAdvanced = true;
      }
    }
    if (taskChanged) {
      this.recordChange('task', 'updated', task.id, task.topic_id, task.id, null, at);
    }
    if (activityAdvanced) {
      task.last_activity_at = at;
      this.touchTopic(task.topic_id, at);
      this.recordChange('topic', 'updated', task.topic_id, task.topic_id, null, null, at);
    }
    if ('topic_id' in body) {
      const nextTopicId = body.topic_id;
      if (!isUuid(nextTopicId) || !this.topics.has(nextTopicId)) throw notFound('topic');
      if (nextTopicId !== task.topic_id) {
        const oldTopicId = task.topic_id;
        task.topic_id = nextTopicId;
        this.touchTopic(nextTopicId, at);
        this.recordChange('task', 'updated', task.id, oldTopicId, task.id, null, at);
        this.recordChange('task', 'updated', task.id, nextTopicId, task.id, null, at);
        if (nextTopicId !== EVERYTHING_TOPIC_ID) {
          this.recordChange('topic', 'updated', nextTopicId, nextTopicId, null, null, at);
        }
      }
    }
    return this.taskJson(task);
  }

  archiveTask(taskId, body) {
    requireKey(body);
    const archived = requireBoolean(body.archived, 'archived');
    const task = this.tasks.get(taskId);
    if (!task) throw notFound('task');
    if (archived === Boolean(task.archived_at)) return this.taskJson(task);
    const at = this.now();
    task.archived_at = archived ? at : null;
    this.recordChange('task', 'updated', task.id, task.topic_id, task.id, null, at);
    return this.taskJson(task);
  }

  postMessage(body) {
    requireKey(body);
    const topic = this.topics.get(body.topic_id);
    if (!topic) throw notFound('topic');
    const taskId = body.task_id === undefined ? null : body.task_id;
    if (taskId !== null) {
      const task = this.tasks.get(taskId);
      if (!task) throw notFound('task');
      if (task.topic_id !== topic.id) throw validation('task_id', 'task_id must belong to topic_id');
    }
    if ('status' in body && taskId === null) throw new FixtureError(422, 'status_requires_task', 'status requires a task_id');
    if ('status' in body && !STATUSES.has(body.status)) throw validation('status', 'status must be working, needs_input, needs_review or done');
    const author = requireAuthor(body.author);
    if (typeof body.body !== 'string' || body.body.length < 1) throw validation('body', 'body must not be empty');
    if (Buffer.byteLength(body.body, 'utf8') > MAX_MESSAGE_BYTES) {
      throw new FixtureError(413, 'body_too_large', 'message body exceeds 102400 bytes', 'body');
    }
    const at = this.now();
    const message = { id: newId(), topic_id: topic.id, task_id: taskId, author, body: body.body, created_at: at };
    this.messages.push(message);
    if (taskId !== null) {
      const task = this.tasks.get(taskId);
      if ('status' in body && body.status !== task.status) task.status = body.status;
      task.last_activity_at = at;
      this.recordChange('message', 'created', message.id, topic.id, taskId, author.kind, at);
      this.recordChange('task', 'updated', taskId, topic.id, taskId, author.kind, at);
    } else {
      this.recordChange('message', 'created', message.id, topic.id, null, author.kind, at);
    }
    this.touchTopic(topic.id, at);
    this.recordChange('topic', 'updated', topic.id, topic.id, null, author.kind, at);
    return this.messageJson(message);
  }

  messageList(query) {
    const topicId = query.get('topic_id') || null;
    const taskId = query.get('task_id') || null;
    if (!topicId && !taskId) throw validation('topic_id', 'topic_id or task_id is required');
    if (topicId && !this.topics.has(topicId)) throw notFound('topic');
    if (taskId) {
      const task = this.tasks.get(taskId);
      if (!task) throw notFound('task');
      if (topicId && task.topic_id !== topicId) throw validation('topic_id', 'task_id must belong to topic_id');
    }
    let messages = [...this.messages];
    if (taskId) messages = messages.filter((message) => message.task_id === taskId);
    else messages = messages.filter((message) => message.task_id === null && message.topic_id === topicId);
    messages.sort((a, b) => {
      if (a.created_at === b.created_at) return sortById(a, b);
      return a.created_at < b.created_at ? -1 : 1;
    });
    const limit = Math.min(200, Math.max(1, Number(query.get('limit') || 50) || 50));
    const before = query.get('before');
    let end = messages.length;
    if (before) {
      const index = Number(Buffer.from(before, 'base64url').toString('utf8'));
      if (Number.isInteger(index) && index >= 0) end = Math.min(index, messages.length);
    }
    const start = Math.max(0, end - limit);
    const page = messages.slice(start, end);
    return {
      messages: page.map((message) => this.messageJson(message)),
      next_cursor: start > 0 ? Buffer.from(String(start), 'utf8').toString('base64url') : null,
    };
  }

  postQuestion(taskId, body) {
    requireKey(body);
    const task = this.tasks.get(taskId);
    if (!task) throw notFound('task');
    const author = requireAuthor(body.author);
    if (typeof body.text !== 'string' || body.text.length < 1 || body.text.length > 4000) {
      throw validation('text', 'text must be 1-4000 characters');
    }
    if (!Array.isArray(body.choices) || body.choices.length < 1 || body.choices.length > 6) {
      throw validation('choices', 'choices must be 1-6 entries');
    }
    const seen = new Set();
    const choices = body.choices.map((choice) => {
      if (!choice || typeof choice !== 'object') throw validation('choices', 'each choice must be an object');
      if (typeof choice.id !== 'string' || choice.id.length < 1 || choice.id.length > 64) {
        throw validation('choices', 'choice id must be 1-64 characters');
      }
      if (seen.has(choice.id)) throw validation('choices', 'choice ids must be unique');
      seen.add(choice.id);
      const label = requireName(choice.label, 'choices.label');
      const description = choice.description === undefined || choice.description === null ? null : choice.description;
      if (description !== null && (typeof description !== 'string' || description.length > 1000)) {
        throw validation('choices', 'choice description must be at most 1000 characters');
      }
      return { id: choice.id, label, description };
    });
    const allowFreeText = requireBoolean(body.allow_free_text, 'allow_free_text');
    const at = this.now();
    for (const question of this.questions.values()) {
      if (question.task_id === taskId && question.status === 'open') {
        question.status = 'withdrawn';
        this.recordChange('question', 'updated', question.id, task.topic_id, taskId, author.kind, at);
      }
    }
    const question = {
      id: newId(),
      task_id: taskId,
      author,
      text: body.text,
      choices,
      allow_free_text: allowFreeText,
      status: 'open',
      answer: null,
      created_at: at,
    };
    this.questions.set(question.id, question);
    task.status = 'needs_input';
    task.last_activity_at = at;
    this.touchTopic(task.topic_id, at);
    this.recordChange('question', 'created', question.id, task.topic_id, taskId, author.kind, at);
    this.recordChange('task', 'updated', taskId, task.topic_id, taskId, author.kind, at);
    this.recordChange('topic', 'updated', task.topic_id, task.topic_id, null, author.kind, at);
    return this.questionJson(question);
  }

  answerQuestion(questionId, body) {
    requireKey(body);
    const question = this.questions.get(questionId);
    if (!question) throw notFound('question');
    if (question.status !== 'open') throw new FixtureError(409, 'question_not_open', 'question is not open');
    const author = requireAuthor(body.author);
    const choiceId = body.choice_id === undefined ? null : body.choice_id;
    const text = body.text === undefined || body.text === null ? null : body.text;
    if (choiceId === null && text === null) throw validation('body', 'choice_id or text is required');
    if (choiceId !== null) {
      if (typeof choiceId !== 'string' || !question.choices.some((choice) => choice.id === choiceId)) {
        throw new FixtureError(422, 'unknown_choice', 'choice_id does not name one of the question\'s choices', 'choice_id');
      }
    }
    if (text !== null) {
      if (typeof text !== 'string') throw validation('text', 'text must be a string');
      const trimmed = text.trim();
      if (trimmed.length < 1 || trimmed.length > 4000) throw validation('text', 'text must be 1-4000 characters after trimming');
      if (!question.allow_free_text) {
        throw new FixtureError(422, 'free_text_not_allowed', 'free text is not allowed for this question', 'text');
      }
      body.text = trimmed;
    }
    const task = this.tasks.get(question.task_id);
    if (!task) throw notFound('task');
    const at = this.now();
    const label = choiceId === null ? null : question.choices.find((choice) => choice.id === choiceId).label;
    const messageBody = label && text !== null ? `${label}\n\n${body.text}` : label ?? body.text;
    const message = {
      id: newId(),
      topic_id: task.topic_id,
      task_id: task.id,
      author,
      body: messageBody,
      created_at: at,
    };
    this.messages.push(message);
    question.status = 'answered';
    question.answer = {
      choice_id: choiceId,
      text: text === null ? null : body.text,
      answered_by: author,
      answered_at: at,
    };
    task.status = 'working';
    task.last_activity_at = at;
    this.touchTopic(task.topic_id, at);
    this.recordChange('question', 'updated', question.id, task.topic_id, task.id, author.kind, at);
    this.recordChange('message', 'created', message.id, task.topic_id, task.id, author.kind, at);
    this.recordChange('task', 'updated', task.id, task.topic_id, task.id, author.kind, at);
    this.recordChange('topic', 'updated', task.topic_id, task.topic_id, null, author.kind, at);
    return this.questionJson(question);
  }

  questionList(taskId) {
    if (!this.tasks.has(taskId)) throw notFound('task');
    return [...this.questions.values()]
      .filter((question) => question.task_id === taskId)
      .sort((a, b) => (a.created_at === b.created_at ? sortById(a, b) : a.created_at < b.created_at ? -1 : 1))
      .map((question) => this.questionJson(question));
  }

  taskList(query) {
    const { tasks, counted, topicId } = this.filterTasks(query);
    tasks.sort(newestFirst);
    const limit = Math.min(200, Math.max(1, Number(query.get('limit') || 50) || 50));
    let start = 0;
    const cursor = query.get('cursor');
    if (cursor) {
      const parsed = Number(Buffer.from(cursor, 'base64url').toString('utf8'));
      if (!Number.isInteger(parsed) || parsed < 0) throw validation('cursor', 'invalid cursor');
      start = parsed;
    }
    const allCounts = this.taskCounts(counted);
    const topicCounts = topicId ? this.taskCounts(counted.filter((task) => task.topic_id === topicId)) : allCounts;
    return {
      tasks: tasks.slice(start, start + limit).map((task) => this.taskJson(task)),
      next_cursor:
        start + limit < tasks.length ? Buffer.from(String(start + limit), 'utf8').toString('base64url') : null,
      counts: { topic: topicCounts, all: allCounts },
    };
  }

  changesPage(query) {
    const head = this.nextCursor - 1;
    const after = Number(query.get('after_cursor') || 0);
    if (!Number.isInteger(after) || after < 0 || after > head) {
      throw new FixtureError(409, 'unknown_cursor', 'unknown cursor; reload from a snapshot');
    }
    const limit = Math.min(500, Math.max(1, Number(query.get('limit') || 100) || 100));
    const topicId = query.get('topic_id');
    const taskId = query.get('task_id');
    const authorKind = query.get('author_kind');
    const candidates = this.changes.filter((change) => change.cursor > after).slice(0, limit);
    const changes = candidates.filter((change) => {
      if (topicId && change.topic_id !== topicId) return false;
      if (taskId && change.task_id !== taskId) return false;
      if (authorKind && change.author_kind !== authorKind) return false;
      return true;
    });
    return {
      changes,
      next_cursor: candidates.length > 0 ? candidates[candidates.length - 1].cursor : after,
      head_cursor: head,
    };
  }

  // ---- HTTP -----------------------------------------------------------

  async handle(req, res, overrideUrl) {
    try {
      const url = overrideUrl || new URL(req.url || '/', 'http://fixture.invalid');
      const pathname = url.pathname.replace(/\/+$/, '') || '/';
      const method = req.method || 'GET';
      const query = url.searchParams;

      if (method === 'POST' && pathname === '/__fixture/reset') {
        json(res, 200, { ok: true });
        return;
      }

      if (method === 'GET' && pathname === '/info') {
        json(res, 200, { name: 'botsitter', version: 'fixture', laws: 8, outgoing_network_calls: false, storage: 'memory' });
        return;
      }

      if (pathname === '/folders') {
        if (method === 'GET') {
          json(res, 200, { folders: this.folderList() });
          return;
        }
        if (method === 'POST') {
          const { raw, body } = await readJson(req);
          await this.write(res, `${method} ${pathname}`, raw, body, () => this.createFolder(body));
          return;
        }
      }

      let match = pathname.match(/^\/folders\/([^/]+)\/rename$/);
      if (match && method === 'POST') {
        const { raw, body } = await readJson(req);
        await this.write(res, `${method} ${pathname}`, raw, body, () => this.renameFolder(decodeURIComponent(match[1]), body));
        return;
      }

      if (pathname === '/folders/reorder' && method === 'POST') {
        const { raw, body } = await readJson(req);
        await this.write(res, `${method} ${pathname}`, raw, body, () => this.reorderFolders(body));
        return;
      }

      match = pathname.match(/^\/folders\/([^/]+)\/delete$/);
      if (match && method === 'POST') {
        const { raw, body } = await readJson(req);
        await this.write(res, `${method} ${pathname}`, raw, body, () => this.deleteFolder(decodeURIComponent(match[1]), body));
        return;
      }

      if (pathname === '/topics' && method === 'GET') {
        json(res, 200, { topics: this.topicList(query.get('archived') === 'true') });
        return;
      }
      if (pathname === '/topics' && method === 'POST') {
        const { raw, body } = await readJson(req);
        await this.write(res, `${method} ${pathname}`, raw, body, () => this.createTopic(body));
        return;
      }

      match = pathname.match(/^\/topics\/([^/]+)$/);
      if (match && method === 'GET') {
        const topic = this.topics.get(decodeURIComponent(match[1]));
        if (!topic) throw notFound('topic');
        json(res, 200, this.topicJson(topic));
        return;
      }

      match = pathname.match(/^\/topics\/([^/]+)\/rename$/);
      if (match && method === 'POST') {
        const { raw, body } = await readJson(req);
        await this.write(res, `${method} ${pathname}`, raw, body, () => this.renameTopic(decodeURIComponent(match[1]), body));
        return;
      }

      match = pathname.match(/^\/topics\/([^/]+)\/move$/);
      if (match && method === 'POST') {
        const { raw, body } = await readJson(req);
        await this.write(res, `${method} ${pathname}`, raw, body, () => this.moveTopic(decodeURIComponent(match[1]), body));
        return;
      }

      match = pathname.match(/^\/topics\/([^/]+)\/archive$/);
      if (match && method === 'POST') {
        const { raw, body } = await readJson(req);
        await this.write(res, `${method} ${pathname}`, raw, body, () => this.archiveTopic(decodeURIComponent(match[1]), body));
        return;
      }

      if (pathname === '/tasks' && method === 'GET') {
        json(res, 200, this.taskList(query));
        return;
      }
      if (pathname === '/tasks' && method === 'POST') {
        const { raw, body } = await readJson(req);
        await this.write(res, `${method} ${pathname}`, raw, body, () => this.createTask(body));
        return;
      }

      match = pathname.match(/^\/tasks\/([^/]+)$/);
      if (match && method === 'GET') {
        const task = this.tasks.get(decodeURIComponent(match[1]));
        if (!task) throw notFound('task');
        json(res, 200, this.taskJson(task));
        return;
      }
      if (match && method === 'POST') {
        const { raw, body } = await readJson(req);
        await this.write(res, `${method} ${pathname}`, raw, body, () => this.updateTask(decodeURIComponent(match[1]), body));
        return;
      }

      match = pathname.match(/^\/tasks\/([^/]+)\/archive$/);
      if (match && method === 'POST') {
        const { raw, body } = await readJson(req);
        await this.write(res, `${method} ${pathname}`, raw, body, () => this.archiveTask(decodeURIComponent(match[1]), body));
        return;
      }

      match = pathname.match(/^\/tasks\/([^/]+)\/questions$/);
      if (match && method === 'POST') {
        const { raw, body } = await readJson(req);
        await this.write(res, `${method} ${pathname}`, raw, body, () => this.postQuestion(decodeURIComponent(match[1]), body));
        return;
      }
      if (match && method === 'GET') {
        json(res, 200, { questions: this.questionList(decodeURIComponent(match[1])) });
        return;
      }

      match = pathname.match(/^\/questions\/([^/]+)\/answer$/);
      if (match && method === 'POST') {
        const { raw, body } = await readJson(req);
        await this.write(res, `${method} ${pathname}`, raw, body, () => this.answerQuestion(decodeURIComponent(match[1]), body));
        return;
      }

      if (pathname === '/messages' && method === 'POST') {
        const { raw, body } = await readJson(req);
        await this.write(res, `${method} ${pathname}`, raw, body, () => this.postMessage(body));
        return;
      }
      if (pathname === '/messages' && method === 'GET') {
        json(res, 200, this.messageList(query));
        return;
      }

      if (pathname === '/changes/head' && method === 'GET') {
        json(res, 200, { cursor: this.nextCursor - 1 });
        return;
      }
      if (pathname === '/changes' && method === 'GET') {
        json(res, 200, this.changesPage(query));
        return;
      }

      throw notFound('operation');
    } catch (error) {
      errorJson(res, error);
    }
  }

  async write(res, operation, raw, body, run) {
    const key = requireKey(body);
    const digest = crypto.createHash('sha256').update(raw).digest('hex');
    const scope = `${operation} ${key}`;
    const existing = this.idempotency.get(scope);
    if (existing) {
      if (existing.digest === digest) {
        json(res, 200, existing.response);
        return;
      }
      throw new FixtureError(409, 'idempotency_key_reused', 'idempotency key reused with a different request');
    }
    const response = await run();
    this.idempotency.set(scope, { digest, response });
    json(res, 200, response);
  }

  snapshot() {
    return {
      folders: this.folderList(),
      topics: this.topicList(true),
      tasks: [...this.tasks.values()].map((task) => this.taskJson(task)),
      messages: this.messages.map((message) => this.messageJson(message)),
      questions: [...this.questions.values()].map((question) => this.questionJson(question)),
    };
  }
}

function createBotsitterFixture(options = {}) {
  const store = new BotsitterStore(options);
  return {
    store,
    handle: (req, res, url) => store.handle(req, res, url),
  };
}

function createBotsitterServer(options = {}) {
  const fixture = createBotsitterFixture(options);
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/__fixture/reset') {
      fixture.store.reset(true);
      json(res, 200, { ok: true });
      return;
    }
    fixture.handle(req, res);
  });
  return { server, store: fixture.store, reset: () => fixture.store.reset(true) };
}

module.exports = {
  EVERYTHING_TOPIC_ID,
  BotsitterStore,
  FixtureError,
  createBotsitterFixture,
  createBotsitterServer,
};

if (require.main === module) {
  const port = Number(process.env.PORT || 9101);
  const { server } = createBotsitterServer();
  server.listen(port, '0.0.0.0', () => {
    console.log(`botsitter contract fixture listening on ${port}`);
  });
}
