import {
  notifyMutationAborted,
  notifyMutationLanded,
  notifyMutationSent,
  notifyMutationSettled,
  onMutationCalls,
  type SettledCall,
} from './call-listeners';

const CALL = { input: 'input', ok: true as const, output: 'output', olderInFlight: 0 };
const FAILED = { input: 'failed', ok: false as const };

function listener() {
  return { sent: vi.fn<(input: unknown) => void>(), landed: vi.fn<(input: unknown) => void>(), settled: vi.fn<(call: SettledCall) => void>(),
    aborted: vi.fn<(input: unknown) => void>(),
  };
}

describe('call listeners', () => {
  // First: the registry is only created by the first listener.
  it('does nothing before any listener was registered', () => {
    expect(() => notifyMutationSent({}, 'input')).not.toThrow();
    expect(() => notifyMutationLanded({}, 'input')).not.toThrow();
    expect(() => notifyMutationAborted({}, 'input')).not.toThrow();
    expect(() => notifyMutationSettled({}, CALL)).not.toThrow();
  });

  it('tells every listener of the id that a call left, landed, then settled', () => {
    const id = {};
    const first = listener();
    const second = listener();
    onMutationCalls(id, first);
    onMutationCalls(id, second);

    notifyMutationSent(id, 'input');
    notifyMutationLanded(id, 'input');
    notifyMutationSettled(id, CALL);

    notifyMutationAborted(id, 'aborted');

    for (const each of [first, second]) {
      expect(each.aborted).toHaveBeenCalledWith('aborted');
      expect(each.sent).toHaveBeenCalledWith('input');
      expect(each.landed).toHaveBeenCalledWith('input');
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
    notifyMutationSent(id, 'input');
    notifyMutationSettled(id, CALL);

    expect(stopped.sent).not.toHaveBeenCalled();
    expect(stopped.settled).not.toHaveBeenCalled();
    expect(kept.sent).toHaveBeenCalledOnce();
    expect(kept.settled).toHaveBeenCalledOnce();
  });

  it('ignores an id nobody listens to, and the listeners of other ids', () => {
    const other = listener();
    onMutationCalls({}, other);

    notifyMutationSent({}, 'input');
    notifyMutationSettled({}, CALL);

    expect(other.sent).not.toHaveBeenCalled();
    expect(other.settled).not.toHaveBeenCalled();
  });
});
