import { untracked } from '@angular/core';
import { pendingCallsOf, type CallRef, type SettledCall } from './call-listeners.js';
import { isEntity, keyOfInput, type Change, type KeyedChanges } from './predicted-changes.js';

/** When a call the view saw was in flight: from the time it left to the time its response landed. */
interface Flight {
  readonly keys: readonly unknown[];
  readonly sentAt: number;
  /** `NOT_LANDED` until then. */
  readonly landedAt: number;
}

const NOT_LANDED = Infinity;
/** The call left before the view was created or a load started: the source may hold newer writes. */
const SENT_BEFORE_SOURCE = -1;

/**
 * Tells whether a settled call overlapped, in flight, a call on the same entity: their responses
 * may land in another order than the server applied them. Creations also share the end of the list.
 */
export function trackContention({ changes, key }: KeyedChanges) {
  const listEnd = {};
  const pendingCalls = (change: Change) => untracked(() => pendingCallsOf(change.pendingInputs));
  const touched = (change: Change, items: readonly unknown[]): unknown[] => [
    ...items.map((item) => keyOfInput(item, key)).filter((itemKey) => itemKey !== undefined),
    ...(change.appends ? [listEnd] : []),
  ];
  // Its output may touch one more entity, e.g. a creation's key given by the server. An output that
  // is no entity is no key either: two deletes answered alike don't share a row.
  const touchedOnceSettled = (change: Change, { call, output }: SettledCall) =>
    touched(change, isEntity(output) ? [call.input, output] : [call.input]);

  let clock = 0;
  // The history can outlive a call while an older request is in flight. Keep its keys and times
  // without retaining the call and its input. Call orders are only unique within one mutation.
  const ids = new WeakMap<CallRef, symbol>();
  const flights = new Map<symbol, Flight>();
  function idOf(call: CallRef): symbol {
    let id = ids.get(call);
    if (!id) {
      id = Symbol();
      ids.set(call, id);
    }
    return id;
  }
  const pendingIds = () => new Set(changes.flatMap(pendingCalls).map((call) => ids.get(call)));

  // The view missed when the calls already pending left: they count as sent before its source.
  for (const change of changes) {
    for (const call of pendingCalls(change)) {
      // Known already if its mutation is listed twice, e.g. in an `insert()` and an `update()`.
      const id = idOf(call);
      const known = flights.get(id)?.keys ?? [];
      flights.set(id, { keys: [...known, ...touched(change, [call.input])], sentAt: SENT_BEFORE_SOURCE, landedAt: NOT_LANDED });
    }
  }
  const landedFlight = (call: CallRef) => {
    const flight = flights.get(idOf(call));
    return flight && flight.landedAt !== NOT_LANDED ? flight : undefined;
  };

  /** Forgets the flights of aborted calls, and the landed ones no pending call can overlap any more. */
  function prune(): void {
    const pending = pendingIds();
    let earliest = Infinity;
    for (const [id, { sentAt }] of flights) {
      if (pending.has(id)) {
        earliest = Math.min(earliest, sentAt);
      }
    }
    for (const [id, { landedAt }] of flights) {
      if (!pending.has(id) && (landedAt === NOT_LANDED || landedAt <= earliest)) {
        flights.delete(id);
      }
    }
  }

  return {
    aborted: prune,
    /** A load started: what it brings may be newer than the writes still in flight. */
    loadStarted(): void {
      const pending = pendingIds();
      for (const [id, flight] of flights) {
        if (pending.has(id)) {
          flights.set(id, { ...flight, sentAt: SENT_BEFORE_SOURCE });
        }
      }
    },
    sent(change: Change, call: CallRef): void {
      // Replaces `SENT_BEFORE_SOURCE` for a call that still waited its turn when the view was created.
      flights.set(idOf(call), { keys: touched(change, [call.input]), sentAt: ++clock, landedAt: NOT_LANDED });
    },
    landed(call: CallRef): void {
      // None for a call aborted in flight and forgotten since: it only lands later.
      const id = idOf(call);
      const flight = flights.get(id);
      if (flight) {
        flights.set(id, { ...flight, landedAt: ++clock });
      }
    },
    /**
     * Whether a settled call overlapped another one on the same entity, or a prediction on it still
     * awaits a reload. One that never landed, its `mutationFn` having thrown at once, or that left
     * before the view was created or a load started counts as contended: it can't be placed in time.
     */
    isContended(change: Change, settled: SettledCall, awaiting: readonly { readonly change: Change; readonly call: CallRef }[]): boolean {
      const own = landedFlight(settled.call);
      if (!own || own.sentAt === SENT_BEFORE_SOURCE) {
        return true;
      }
      const ownKeys = touchedOnceSettled(change, settled);
      const sharesKey = (keys: readonly unknown[]) => keys.some((otherKey) => ownKeys.includes(otherKey));
      const pending = pendingIds();
      const conflicts = ([id, other]: readonly [symbol, Flight]) =>
        other !== own &&
        // An aborted call may have left the pending ones before its abort is told.
        (other.landedAt !== NOT_LANDED || pending.has(id)) &&
        other.sentAt < own.landedAt &&
        other.landedAt > own.sentAt &&
        sharesKey(other.keys);
      return Array.from(flights).some(conflicts) || awaiting.some((previous) => sharesKey(touched(previous.change, [previous.call.input])));
    },
    /**
     * Records what a settled call touched, for the calls still in flight: two updates of different
     * entities may be answered with the same third one, e.g. two votes with the total.
     */
    settled(change: Change, settled: SettledCall): void {
      const landed = landedFlight(settled.call);
      if (landed) {
        flights.set(idOf(settled.call), { ...landed, keys: touchedOnceSettled(change, settled) });
      }
      prune();
    },
  };
}
