import { describe, expect, it } from 'vite-plus/test';
import { HookBus } from './hooks.ts';
import type { PostRecord } from './repository.ts';

const post = { id: 'p1' } as PostRecord;

describe('HookBus', () => {
  it('runs handlers in order and supports unsubscribe', async () => {
    const bus = new HookBus();
    const calls: string[] = [];
    bus.on('post:afterDelete', () => {
      calls.push('a');
    });
    const off = bus.on('post:afterDelete', () => {
      calls.push('b');
    });
    await bus.emit('post:afterDelete', { post, reason: 'deleted', delivered: true });
    off();
    await bus.emit('post:afterDelete', { post, reason: 'deleted', delivered: true });
    expect(calls).toEqual(['a', 'b', 'a']);
  });

  it('isolates handler failures', async () => {
    const errors: unknown[] = [];
    const bus = new HookBus({ onError: (_hook, error) => errors.push(error) });
    const calls: string[] = [];
    bus.on('post:afterDelete', () => {
      throw new Error('boom');
    });
    bus.on('post:afterDelete', () => {
      calls.push('after');
    });
    await bus.emit('post:afterDelete', { post, reason: 'unpublished', delivered: true });
    expect(calls).toEqual(['after']);
    expect(errors).toHaveLength(1);
  });
});
