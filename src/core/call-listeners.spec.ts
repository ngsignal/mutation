import { signal } from '@angular/core';
import {
  exposePendingCalls,
  notifyMutationAborted,
  notifyMutationLanded,
  notifyMutationSent,
  notifyMutationSettled,
  onMutationCalls,
  pendingCallsOf,
  type CallRef,
  type SettledCall,
} from './call-listeners';

const SENT = { input: 'input', order: 0 };
const ABORTED = { input: 'aborted', order: 1 };
const CALL = { call: SENT, ok: true as const, output: 'output' };
const FAILED = { call: { input: 'failed', order: 2 }, ok: false as const };

function listener() {
  return {
    sent: vi.fn<(call: CallRef) => void>(),
    landed: vi.fn<(call: CallRef) => void>(),
    settled: vi.fn<(settled: SettledCall) => void>(),
    aborted: vi.fn<(call: CallRef) => void>(),
  };
}

describe('call listeners', () => {
  // First: the registry is only created by the first listener.
  it('does nothing before any listener was registered', () => {
    expect(() => notifyMutationSent({}, SENT)).not.toThrow();
    expect(() => notifyMutationLanded({}, SENT)).not.toThrow();
    expect(() => notifyMutationAborted({}, SENT)).not.toThrow();
    expect(() => notifyMutationSettled({}, CALL)).not.toThrow();
    expect(pendingCallsOf(signal(['input']))).toEqual([SENT]);
  });

  it('reads the calls a mutation exposes behind its pending inputs, or one call per input of another signal', () => {
    const pendingInputs = signal(['same', 'same']);
    const calls = [
      { input: 'same', order: 0 },
      { input: 'same', order: 1 },
    ];
    exposePendingCalls(pendingInputs, () => calls);

    const [first, second] = pendingCallsOf(pendingInputs);
    expect([first, second]).toEqual(calls);
    expect(first).toBe(calls[0]);
    expect(second).toBe(calls[1]);
    expect(pendingCallsOf(signal(['by hand']))).toEqual([{ input: 'by hand', order: 0 }]);
  });

  it('tells every listener of the id that a call left, landed, then settled', () => {
    const id = {};
    const first = listener();
    const second = listener();
    onMutationCalls(id, first);
    onMutationCalls(id, second);

    notifyMutationSent(id, SENT);
    notifyMutationLanded(id, SENT);
    notifyMutationSettled(id, CALL);

    notifyMutationAborted(id, ABORTED);

    for (const each of [first, second]) {
      expect(each.aborted).toHaveBeenCalledWith(ABORTED);
      expect(each.sent).toHaveBeenCalledWith(SENT);
      expect(each.landed).toHaveBeenCalledWith(SENT);
      expect(each.settled).toHaveBeenCalledWith(CALL);
    }
  });

  it('tells a listener registered during a notification from the next call on', () => {
    const id = {};
    const late = listener();
    onMutationCalls(id, { ...listener(), settled: () => onMutationCalls(id, late) });

    notifyMutationSettled(id, CALL);
    expect(late.settled).not.toHaveBeenCalled();

    notifyMutationSettled(id, FAILED);
    expect(late.settled).toHaveBeenCalledWith(FAILED);
  });

  it('stops telling a listener once its stop function ran, and leaves the others', () => {
    const id = {};
    const stopped = listener();
    const kept = listener();
    const stop = onMutationCalls(id, stopped);
    onMutationCalls(id, kept);

    stop();
    notifyMutationSent(id, SENT);
    notifyMutationSettled(id, CALL);

    expect(stopped.sent).not.toHaveBeenCalled();
    expect(stopped.settled).not.toHaveBeenCalled();
    expect(kept.sent).toHaveBeenCalledOnce();
    expect(kept.settled).toHaveBeenCalledOnce();
  });

  it('reports all listener failures after notifying the remaining views', () => {
    const id = {};
    const failed = () => { throw new Error('invalid key'); };
    onMutationCalls(id, { ...listener(), settled: failed });
    onMutationCalls(id, { ...listener(), settled: failed });
    const last = listener();
    onMutationCalls(id, last);

    expect(() => notifyMutationSettled(id, CALL)).toThrow(AggregateError);
    expect(last.settled).toHaveBeenCalledOnce();
  });

  it('ignores an id nobody listens to, and the listeners of other ids', () => {
    const other = listener();
    onMutationCalls({}, other);

    notifyMutationSent({}, SENT);
    notifyMutationSettled({}, CALL);

    expect(other.sent).not.toHaveBeenCalled();
    expect(other.settled).not.toHaveBeenCalled();
  });
});
