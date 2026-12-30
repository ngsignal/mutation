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
  const flights = new Map<CallRef, Flight>();
  // The calls already pending when it was created count as in flight since ever: it missed their start.
  for (const change of changes) {
    for (const call of pendingCalls(change)) {
      // Known already if its mutation is listed twice, e.g. in an `insert()` and an `update()`.
      const known = flights.get(call)?.keys ?? [];
      flights.set(call, { keys: [...known, ...touched(change, [call.input])], sentAt: -1, landedAt: NOT_LANDED });
    }
  }
  const landedFlight = (call: CallRef) => {
    const flight = flights.get(call);
    return flight && flight.landedAt !== NOT_LANDED ? flight : undefined;
  };

  /** Forgets the flights of aborted calls, and the landed ones no pending call can overlap any more. */
  function prune(): void {
    const pending = new Set(changes.flatMap(pendingCalls));
    const earliest = Math.min(...Array.from(flights, ([call, { sentAt }]) => (pending.has(call) ? sentAt : Infinity)));
    for (const [call, { landedAt }] of flights) {
      if (!pending.has(call) && (landedAt === NOT_LANDED || landedAt <= earliest)) {
        flights.delete(call);
      }
    }
  }

  return {
    aborted: prune,
    sent(change: Change, call: CallRef): void {
      // In place of the flight "since ever" of a call that waited its turn when the view was created.
      flights.set(call, { keys: touched(change, [call.input]), sentAt: ++clock, landedAt: NOT_LANDED });
    },
    landed(call: CallRef): void {
      // None for a call aborted in flight and forgotten since: it only lands later.
      const flight = flights.get(call);
      if (flight) {
        flights.set(call, { ...flight, landedAt: ++clock });
      }
    },
    /**
     * Whether a settled call overlapped another one on the same entity, or a prediction on it still
     * awaits a reload. One that never landed, its `mutationFn` having thrown at once, counts as
     * contended: it can't be placed in time.
     */
    isContended(change: Change, settled: SettledCall, awaiting: readonly { readonly change: Change; readonly call: CallRef }[]): boolean {
      const own = landedFlight(settled.call);
      if (!own) {
        return true;
      }
      const ownKeys = touchedOnceSettled(change, settled);
      const sharesKey = (keys: readonly unknown[]) => keys.some((otherKey) => ownKeys.includes(otherKey));
      // An aborted call may have left the pending ones before its abort is told.
      const pending = new Set(changes.flatMap(pendingCalls));
      const overlaps = ([call, other]: readonly [CallRef, Flight]) =>
        call !== settled.call &&
        (other.landedAt !== NOT_LANDED || pending.has(call)) &&
        other.sentAt < own.landedAt &&
        other.landedAt > own.sentAt &&
        sharesKey(other.keys);
      return Array.from(flights).some(overlaps) || awaiting.some((previous) => sharesKey(touched(previous.change, [previous.call.input])));
    },
    /**
     * Records what a settled call touched, for the calls still in flight: two updates of different
     * entities may be answered with the same third one, e.g. two votes with the total.
     */
    settled(change: Change, settled: SettledCall): void {
      const landed = landedFlight(settled.call);
      if (landed) {
        flights.set(settled.call, { ...landed, keys: touchedOnceSettled(change, settled) });
      }
      prune();
    },
  };
}
