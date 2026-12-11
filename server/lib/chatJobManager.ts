import type {
  ChatJobSnapshot,
  ChatJobStatus,
  ChatMessage,
  RagCitation,
  ToolCallTrace,
} from '../types.ts';

export interface SseSubscriber {
  write: (chunk: string) => void;
  end: () => void;
  isClosed?: () => boolean;
}

export interface ChatJobRuntime {
  id: string;
  chatId: string;
  userId: string;
  modelId: string;
  status: ChatJobStatus;
  partialContent: string;
  reasoning: string;
  citations: RagCitation[];
  toolCalls: ToolCallTrace[];
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  assistantMessageId?: string;
  errorMessage?: string;
  abortController: AbortController;
  subscribers: Set<SseSubscriber>;
}

function formatSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export class ChatJobManager {
  private readonly jobs = new Map<string, ChatJobRuntime>();

  createJob(input: {
    id: string;
    chatId: string;
    userId: string;
    modelId: string;
    startedAt?: string;
  }): ChatJobRuntime {
    const now = input.startedAt || new Date().toISOString();
    const runtime: ChatJobRuntime = {
      id: input.id,
      chatId: input.chatId,
      userId: input.userId,
      modelId: input.modelId,
      status: 'running',
      partialContent: '',
      reasoning: '',
      citations: [],
      toolCalls: [],
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
      abortController: new AbortController(),
      subscribers: new Set<SseSubscriber>(),
    };
    this.jobs.set(runtime.id, runtime);
    return runtime;
  }

  getJob(jobId: string): ChatJobRuntime | undefined {
    return this.jobs.get(jobId);
  }

  getActiveJobForChat(chatId: string, userId: string): ChatJobRuntime | undefined {
    for (const job of this.jobs.values()) {
      if (job.chatId === chatId && job.userId === userId && job.status === 'running') {
        return job;
      }
    }
    return undefined;
  }

  toSnapshot(runtime: ChatJobRuntime): ChatJobSnapshot {
    return {
      id: runtime.id,
      chatId: runtime.chatId,
      userId: runtime.userId,
      modelId: runtime.modelId,
      status: runtime.status,
      partialContent: runtime.partialContent,
      reasoning: runtime.reasoning,
      citations: [...runtime.citations],
      toolCalls: [...runtime.toolCalls],
      assistantMessageId: runtime.assistantMessageId,
      errorMessage: runtime.errorMessage,
      startedAt: runtime.startedAt,
      updatedAt: runtime.updatedAt,
      finishedAt: runtime.finishedAt,
    };
  }

  attachSubscriber(jobId: string, subscriber: SseSubscriber, sendSnapshot = true): boolean {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'running') return false;
    job.subscribers.add(subscriber);
    if (sendSnapshot) {
      this.safeWrite(subscriber, formatSseEvent('snapshot', { job: this.toSnapshot(job) }));
    }
    return true;
  }

  detachSubscriber(jobId: string, subscriber: SseSubscriber): void {
    const job = this.jobs.get(jobId);
    if (!job) return;
    job.subscribers.delete(subscriber);
  }

  broadcast(jobId: string, event: string, data: unknown): void {
    const job = this.jobs.get(jobId);
    if (!job) return;
    const payload = formatSseEvent(event, data);
    for (const sub of Array.from(job.subscribers)) {
      if (sub.isClosed?.()) {
        job.subscribers.delete(sub);
        continue;
      }
      this.safeWrite(sub, payload, job.subscribers);
    }
  }

  appendCitations(jobId: string, citations: RagCitation[]): void {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'running') return;
    job.citations.push(...citations);
    job.updatedAt = new Date().toISOString();
    this.broadcast(jobId, 'citations', { citations });
  }

  appendToolCall(jobId: string, trace: ToolCallTrace): void {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'running') return;
    job.toolCalls.push(trace);
    job.updatedAt = new Date().toISOString();
    this.broadcast(jobId, 'tool_call', { trace });
  }

  setReasoning(jobId: string, reasoning: string): void {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'running') return;
    job.reasoning = reasoning;
    job.updatedAt = new Date().toISOString();
    this.broadcast(jobId, 'reasoning', { reasoning });
  }

  appendDelta(jobId: string, delta: string): void {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'running' || !delta) return;
    job.partialContent += delta;
    job.updatedAt = new Date().toISOString();
    this.broadcast(jobId, 'delta', { delta });
  }

  completeJob(jobId: string, message: ChatMessage): ChatJobRuntime | undefined {
    const job = this.jobs.get(jobId);
    if (!job) return undefined;
    job.status = 'completed';
    job.assistantMessageId = message.id;
    job.partialContent = message.content;
    job.updatedAt = new Date().toISOString();
    job.finishedAt = job.updatedAt;
    this.broadcast(jobId, 'done', { message });
    this.closeAllSubscribers(job);
    this.jobs.delete(jobId);
    return job;
  }

  failJob(jobId: string, errorMessage: string): ChatJobRuntime | undefined {
    const job = this.jobs.get(jobId);
    if (!job) return undefined;
    job.status = 'failed';
    job.errorMessage = errorMessage;
    job.updatedAt = new Date().toISOString();
    job.finishedAt = job.updatedAt;
    this.broadcast(jobId, 'error', { error: errorMessage });
    this.closeAllSubscribers(job);
    this.jobs.delete(jobId);
    return job;
  }

  stopJob(jobId: string, message?: ChatMessage): ChatJobRuntime | undefined {
    const job = this.jobs.get(jobId);
    if (!job) return undefined;
    if (job.status !== 'running') return job;
    job.status = 'stopped';
    job.assistantMessageId = message?.id;
    job.updatedAt = new Date().toISOString();
    job.finishedAt = job.updatedAt;
    if (!job.abortController.signal.aborted) {
      job.abortController.abort();
    }
    this.broadcast(jobId, 'stopped', {
      jobId: job.id,
      message: message || null,
    });
    this.closeAllSubscribers(job);
    this.jobs.delete(jobId);
    return job;
  }

  private safeWrite(
    subscriber: SseSubscriber,
    chunk: string,
    ownerSet?: Set<SseSubscriber>
  ): void {
    try {
      subscriber.write(chunk);
    } catch {
      ownerSet?.delete(subscriber);
    }
  }

  private closeAllSubscribers(job: ChatJobRuntime): void {
    for (const sub of Array.from(job.subscribers)) {
      try {
        sub.end();
      } catch {
        // ignore
      }
      job.subscribers.delete(sub);
    }
  }
}

export const chatJobManager = new ChatJobManager();
