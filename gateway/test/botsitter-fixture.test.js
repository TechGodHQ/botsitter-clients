'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createBotsitterServer, EVERYTHING_TOPIC_ID } = require('../../fixtures/botsitter-fixture.js');

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}

function request(port, requestPath, { method = 'GET', body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: requestPath,
        method,
        headers: payload
          ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }
          : {},
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, body: json, text });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const AUTHOR = { id: 'dddddddd-0000-4000-8000-000000000001', name: 'Ada Example', kind: 'person' };

test('BotSitter contract fixture', async (t) => {
  const { server } = createBotsitterServer();
  const port = await listen(server);
  t.after(() => closeServer(server));

  await t.test('seeded topic_list is everything first and hides archived by default', async () => {
    const active = await request(port, '/topics');
    assert.equal(active.status, 200);
    assert.equal(active.body.topics[0].id, EVERYTHING_TOPIC_ID);
    assert.equal(active.body.topics[0].name, 'everything');
    assert.deepEqual(
      active.body.topics.map((topic) => topic.name),
      ['everything', 'Launch check-in', 'Design notes', 'Garden plan', 'Reading list'],
    );
    assert.ok(!active.body.topics.some((topic) => topic.name === 'Old ideas'));

    const all = await request(port, '/topics?archived=true');
    assert.ok(all.body.topics.some((topic) => topic.name === 'Old ideas' && topic.archived_at !== null));

    const folders = await request(port, '/folders');
    assert.deepEqual(folders.body.folders.map((folder) => folder.name), ['Work', 'Studio']);
  });

  await t.test('the built-in everything topic is immutable', async () => {
    const renamed = await request(port, `/topics/${EVERYTHING_TOPIC_ID}/rename`, {
      method: 'POST',
      body: { idempotency_key: 'immutable-rename', name: 'renamed' },
    });
    assert.equal(renamed.status, 409);
    assert.equal(renamed.body.error.code, 'builtin_topic_immutable');

    const archived = await request(port, `/topics/${EVERYTHING_TOPIC_ID}/archive`, {
      method: 'POST',
      body: { idempotency_key: 'immutable-archive', archived: true },
    });
    assert.equal(archived.status, 409);
    assert.equal(archived.body.error.code, 'builtin_topic_immutable');
  });

  await t.test('topic create, rename, move and archive round-trip', async () => {
    const folder = await request(port, '/folders', {
      method: 'POST',
      body: { idempotency_key: 'folder-home', name: 'Home' },
    });
    assert.equal(folder.status, 200);

    const created = await request(port, '/topics', {
      method: 'POST',
      body: { idempotency_key: 'topic-weekend', name: 'Weekend', folder_id: folder.body.id },
    });
    assert.equal(created.status, 200);
    assert.equal(created.body.folder_id, folder.body.id);

    const renamed = await request(port, `/topics/${created.body.id}/rename`, {
      method: 'POST',
      body: { idempotency_key: 'topic-weekend-rename', name: 'Weekend plans' },
    });
    assert.equal(renamed.body.name, 'Weekend plans');

    const archived = await request(port, `/topics/${created.body.id}/archive`, {
      method: 'POST',
      body: { idempotency_key: 'topic-weekend-archive', archived: true },
    });
    assert.notEqual(archived.body.archived_at, null);
    const active = await request(port, '/topics');
    assert.ok(!active.body.topics.some((topic) => topic.id === created.body.id));

    const restored = await request(port, `/topics/${created.body.id}/archive`, {
      method: 'POST',
      body: { idempotency_key: 'topic-weekend-restore', archived: false },
    });
    assert.equal(restored.body.archived_at, null);
    const listed = await request(port, '/topics?archived=true');
    assert.ok(listed.body.topics.some((topic) => topic.id === created.body.id));
  });

  await t.test('deleting a folder leaves its topics unfiled', async () => {
    const folder = await request(port, '/folders', {
      method: 'POST',
      body: { idempotency_key: 'folder-temp', name: 'Temp' },
    });
    const topic = await request(port, '/topics', {
      method: 'POST',
      body: { idempotency_key: 'topic-temp', name: 'Filed', folder_id: folder.body.id },
    });
    const deleted = await request(port, `/folders/${folder.body.id}/delete`, {
      method: 'POST',
      body: { idempotency_key: 'folder-temp-delete' },
    });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.id, folder.body.id);
    const after = await request(port, `/topics/${topic.body.id}`);
    assert.equal(after.body.folder_id, null);
  });

  await t.test('folder reorder rejects a set that is not exactly the folders', async () => {
    const folders = await request(port, '/folders');
    const ids = folders.body.folders.map((folder) => folder.id);
    const bad = await request(port, '/folders/reorder', {
      method: 'POST',
      body: { idempotency_key: 'reorder-bad', folder_ids: ids.slice(1) },
    });
    assert.equal(bad.status, 422);
    const good = await request(port, '/folders/reorder', {
      method: 'POST',
      body: { idempotency_key: 'reorder-good', folder_ids: [...ids].reverse() },
    });
    assert.equal(good.status, 200);
    assert.deepEqual(good.body.folders.map((folder) => folder.id), [...ids].reverse());
  });

  await t.test('idempotent replay returns the first result and a reused key with a different body is refused', async () => {
    const body = { idempotency_key: 'replay-1', name: 'Replay topic' };
    const first = await request(port, '/topics', { method: 'POST', body });
    const replay = await request(port, '/topics', { method: 'POST', body });
    assert.equal(replay.body.id, first.body.id);
    const conflict = await request(port, '/topics', {
      method: 'POST',
      body: { idempotency_key: 'replay-1', name: 'Different' },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error.code, 'idempotency_key_reused');
    const listed = await request(port, '/topics?archived=true');
    const matches = listed.body.topics.filter((topic) => topic.name === 'Replay topic');
    assert.equal(matches.length, 1);
  });

  await t.test('task, message and question round-trip, including the answer message', async () => {
    const task = await request(port, '/tasks', {
      method: 'POST',
      body: { idempotency_key: 'task-1', topic_id: EVERYTHING_TOPIC_ID, title: 'Sort the inbox' },
    });
    assert.equal(task.status, 200);
    assert.equal(task.body.status, 'working');

    const message = await request(port, '/messages', {
      method: 'POST',
      body: {
        idempotency_key: 'message-1',
        topic_id: EVERYTHING_TOPIC_ID,
        task_id: task.body.id,
        author: AUTHOR,
        body: 'First note.',
      },
    });
    assert.equal(message.status, 200);
    assert.equal(message.body.task_id, task.body.id);
    assert.equal(message.body.topic_id, EVERYTHING_TOPIC_ID);

    const question = await request(port, `/tasks/${task.body.id}/questions`, {
      method: 'POST',
      body: {
        idempotency_key: 'question-1',
        author: AUTHOR,
        text: 'Which bin first?',
        choices: [{ id: 'a', label: 'Blue' }, { id: 'b', label: 'Green' }],
        allow_free_text: false,
      },
    });
    assert.equal(question.status, 200);
    assert.equal(question.body.status, 'open');

    const reading = await request(port, `/tasks/${task.body.id}`);
    assert.equal(reading.body.status, 'needs_input');

    const answer = await request(port, `/questions/${question.body.id}/answer`, {
      method: 'POST',
      body: { idempotency_key: 'answer-1', author: AUTHOR, choice_id: 'a' },
    });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.status, 'answered');
    assert.equal(answer.body.answer.choice_id, 'a');

    const thread = await request(port, `/messages?task_id=${task.body.id}`);
    assert.equal(thread.body.messages.length, 2);
    assert.equal(thread.body.messages[1].body, 'Blue');

    const reopened = await request(port, `/tasks/${task.body.id}`);
    assert.equal(reopened.body.status, 'working');

    const secondAnswer = await request(port, `/questions/${question.body.id}/answer`, {
      method: 'POST',
      body: { idempotency_key: 'answer-2', author: AUTHOR, choice_id: 'b' },
    });
    assert.equal(secondAnswer.status, 409);
    assert.equal(secondAnswer.body.error.code, 'question_not_open');

    const counts = await request(port, '/tasks');
    assert.equal(counts.body.counts.all.working >= 1, true);
  });

  await t.test('an oversized message body is refused and saves nothing', async () => {
    const body = {
      idempotency_key: 'oversized',
      topic_id: EVERYTHING_TOPIC_ID,
      author: AUTHOR,
      body: 'x'.repeat(102401),
    };
    const refused = await request(port, '/messages', { method: 'POST', body });
    assert.equal(refused.status, 413);
    assert.equal(refused.body.error.code, 'body_too_large');
    const chat = await request(port, `/messages?topic_id=${EVERYTHING_TOPIC_ID}`);
    assert.ok(!chat.body.messages.some((message) => message.body.length > 102400));
  });

  await t.test('changes_head and changes_list follow the cursor', async () => {
    const head = await request(port, '/changes/head');
    assert.equal(head.status, 200);
    assert.ok(head.body.cursor >= 0);
    const page = await request(port, '/changes');
    assert.equal(page.status, 200);
    assert.ok(Array.isArray(page.body.changes));
    assert.equal(page.body.head_cursor, head.body.cursor);
    const unknown = await request(port, '/changes?after_cursor=999999');
    assert.equal(unknown.status, 409);
    assert.equal(unknown.body.error.code, 'unknown_cursor');
  });
});
