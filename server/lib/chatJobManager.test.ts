import assert from 'node:assert/strict';
import test from 'node:test';
import { ChatJobManager, type SseSubscriber } from './chatJobManager.ts';

function createMemorySubscriber() {
  const chunks: string[] = [];
  let ended = false;
  const sub: SseSubscriber = {
    write: (c) => chunks.push(c),
    end: () => {
      ended = true;
    },
    isClosed: () => ended,
  };
  return { sub, chunks, isEnded: () => ended };
}

test('ChatJobManager keeps running after client disconnects and replays snapshot on reconnect', () => {
  const manager = new ChatJobManager();
  const job = manager.createJob({
    id: 'job-1',
    chatId: 'chat-1',
    userId: 'user-1',
    modelId: 'gemini-4-hydrogen',
  });

  const client1 = createMemorySubscriber();
  manager.attachSubscriber(job.id, client1.sub, false);
  manager.appendDelta(job.id, 'Hello ');

  // Simulate user closing browser tab mid-generation
  manager.detachSubscriber(job.id, client1.sub);

  // Background generation continues while zero clients are connected
  assert.equal(job.status, 'running');
  assert.equal(job.abortController.signal.aborted, false);
  manager.appendDelta(job.id, 'world!');
  assert.equal(job.partialContent, 'Hello world!');

  // User reopens browser and re-attaches to job stream
  const client2 = createMemorySubscriber();
  const attached = manager.attachSubscriber(job.id, client2.sub, true);
  assert.equal(attached, true);
  assert.ok(client2.chunks[0]?.includes('event: snapshot'));
  assert.ok(client2.chunks[0]?.includes('Hello world!'));

  manager.completeJob(job.id, {
    id: 'msg-1',
    chatId: 'chat-1',
    role: 'assistant',
    content: 'Hello world!',
    createdAt: new Date().toISOString(),
  });

  assert.equal(client2.isEnded(), true);
  assert.equal(manager.getJob(job.id), undefined);
});

test('ChatJobManager stopJob aborts signal and notifies subscribers', () => {
  const manager = new ChatJobManager();
  const job = manager.createJob({
    id: 'job-stop',
    chatId: 'chat-2',
    userId: 'user-1',
    modelId: 'gemini-4-hydrogen',
  });

  const client = createMemorySubscriber();
  manager.attachSubscriber(job.id, client.sub, false);
  manager.appendDelta(job.id, 'Partial output');
  manager.stopJob(job.id);

  assert.equal(job.status, 'stopped');
  assert.equal(job.abortController.signal.aborted, true);
  assert.equal(client.isEnded(), true);
  assert.ok(client.chunks.some((c) => c.includes('event: stopped')));
});
