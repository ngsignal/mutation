import { signal } from '@angular/core';
import { onMutationCalls, openCallChannel, pendingCallsOf, type CallRef, type SettledCall } from './call-listeners';

const SENT = { input: 'input', order: 0 };
const ABORTED = { input: 'aborted', order: 1 };
const CALL = { call: SENT, ok: true as const, output: 'output' };
const FAILED = { call: { input: 'failed', order: 2 }, ok: false as const, error: 'error' };

function listener() {
  return {
    sent: vi.fn<(call: CallRef) => void>(),
    landed: vi.fn<(call: CallRef) => void>(),
    settled: vi.fn<(settled: SettledCall) => void>(),
    aborted: vi.fn<(call: CallRef) => void>(),
  };
}

function openChannel() {
  const id = {};
  return { id, channel: openCallChannel(id, () => []) };
}

describe('call listeners', () => {
  // First: the registry is only created by the first mutation.
  it('hears nothing from a mutation implemented by hand, and reads one call per input', () => {
    const pendingInputs = signal(['input']);
    const stop = onMutationCalls(pendingInputs, listener());

    expect(pendingCallsOf(pendingInputs)).toEqual([SENT]);
    expect(stop).not.toThrow();
  });

  it('reads the calls a mutation exposes behind its pending inputs, or one call per input of another signal', () => {
    const pendingInputs = signal(['same', 'same']);
    const calls = [
      { input: 'same', order: 0 },
      { input: 'same', order: 1 },
    ];
    openCallChannel(pendingInputs, () => calls);

    const [first, second] = pendingCallsOf(pendingInputs);
    expect([first, second]).toEqual(calls);
    expect(first).toBe(calls[0]);
    expect(second).toBe(calls[1]);
    expect(pendingCallsOf(signal(['by hand']))).toEqual([{ input: 'by hand', order: 0 }]);
  });

  it('tells every listener of the id that a call left, landed, then settled', () => {
    const { id, channel } = openChannel();
    const first = listener();
    const second = listener();
    onMutationCalls(id, first);
    onMutationCalls(id, second);

    channel.sent(SENT);
    channel.landed(SENT);
    channel.settled(CALL);

    channel.aborted(ABORTED);

    for (const each of [first, second]) {
      expect(each.aborted).toHaveBeenCalledWith(ABORTED);
      expect(each.sent).toHaveBeenCalledWith(SENT);
      expect(each.landed).toHaveBeenCalledWith(SENT);
      expect(each.settled).toHaveBeenCalledWith(CALL);
    }
  });

  it('tells a listener registered during a notification from the next call on', () => {
    const { id, channel } = openChannel();
    const late = listener();
    onMutationCalls(id, { ...listener(), settled: () => onMutationCalls(id, late) });

    channel.settled(CALL);
    expect(late.settled).not.toHaveBeenCalled();

    channel.settled(FAILED);
    expect(late.settled).toHaveBeenCalledWith(FAILED);
  });

  it('stops telling a listener once its stop function ran, and leaves the others', () => {
    const { id, channel } = openChannel();
    const stopped = listener();
    const kept = listener();
    const stop = onMutationCalls(id, stopped);
    onMutationCalls(id, kept);

    stop();
    channel.sent(SENT);
    channel.settled(CALL);

    expect(stopped.sent).not.toHaveBeenCalled();
    expect(stopped.settled).not.toHaveBeenCalled();
    expect(kept.sent).toHaveBeenCalledOnce();
    expect(kept.settled).toHaveBeenCalledOnce();
  });

  it('reports all listener failures after notifying the remaining views', () => {
    const { id, channel } = openChannel();
    const failed = () => { throw new Error('invalid key'); };
    onMutationCalls(id, { ...listener(), settled: failed });
    onMutationCalls(id, { ...listener(), settled: failed });
    const last = listener();
    onMutationCalls(id, last);

    expect(() => channel.settled(CALL)).toThrow(AggregateError);
    expect(last.settled).toHaveBeenCalledOnce();
  });

  it('tells nobody without a listener, nor the listeners of another mutation', () => {
    const { channel } = openChannel();
    const other = listener();
    onMutationCalls(openChannel().id, other);

    channel.sent(SENT);
    channel.settled(CALL);

    expect(other.sent).not.toHaveBeenCalled();
    expect(other.settled).not.toHaveBeenCalled();
  });
});
