import { untracked } from '@angular/core';
import { callClock, pendingCallsOf, type CallRef, type SettledCall } from './call-listeners.js';
import { isEntity, keyOfInput, type Change, type KeyedChanges } from './predicted-changes.js';

interface Flight {
  readonly keys: readonly unknown[];
  readonly sentAt: number;
  /** `Infinity` until then. */
  readonly landedAt: number;
}

/** Whether two calls on the same entity were in flight together. */
function overlaps(one: Flight, other: Flight): boolean {
  return one.sentAt < other.landedAt && other.sentAt < one.landedAt && one.keys.some((key) => other.keys.includes(key));
}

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

  /** When a settled call was in flight. None if its `mutationFn` threw at once: it never landed. */
  function flightOf(change: Change, settled: SettledCall): Flight | undefined {
    const { sentAt, landedAt } = settled.call;
    return sentAt === undefined || landedAt === undefined ? undefined : { keys: touchedOnceSettled(change, settled), sentAt, landedAt };
  }

  function pendingFlights(): readonly Flight[] {
    return changes.flatMap((change) =>
      pendingCalls(change).flatMap(({ input, sentAt, landedAt = Infinity }) =>
        sentAt === undefined ? [] : [{ keys: touched(change, [input]), sentAt, landedAt }],
      ),
    );
  }

  // When the source was last asked for its value, here or before the view was created.
  let sourceReadAt = callClock.now();
  // The load may have read them, then a newer write.
  const sentDuringLoad = new WeakSet<CallRef>();
  // Keys and dates only: the history can outlive a call, and must not retain its input.
  let settledFlights: readonly Flight[] = [];

  /** Forgets the settled calls no pending one can overlap any more. */
  function prune(): void {
    const earliest = pendingFlights().reduce((sentAt, flight) => Math.min(sentAt, flight.sentAt), Infinity);
    settledFlights = settledFlights.filter((flight) => flight.landedAt > earliest);
  }

  return {
    aborted: prune,
    loadStarted(): void {
      sourceReadAt = callClock.now();
    },
    sentWhileLoading(call: CallRef): void {
      sentDuringLoad.add(call);
    },
    /**
     * Whether the response of a settled call can't be written: the call overlapped another one on the
     * same entity, a prediction on it still awaits a reload, or the source may hold a newer write,
     * from a load the call overlapped. One that never landed can't be placed in time: it counts as contended.
     */
    isContended(change: Change, settled: SettledCall, awaiting: readonly { readonly change: Change; readonly call: CallRef }[]): boolean {
      const own = flightOf(change, settled);
      if (!own || own.sentAt <= sourceReadAt || sentDuringLoad.has(settled.call)) {
        return true;
      }
      const sharesKey = (previous: { readonly change: Change; readonly call: CallRef }) =>
        touched(previous.change, [previous.call.input]).some((touchedKey) => own.keys.includes(touchedKey));
      // The same date is the same call: its mutation may be listed twice, in an `insert()` and an `update()`.
      return (
        [...pendingFlights(), ...settledFlights].some((other) => other.sentAt !== own.sentAt && overlaps(own, other)) ||
        awaiting.some(sharesKey)
      );
    },
    /**
     * Records what a settled call touched, for the calls still in flight: two updates of different
     * entities may be answered with the same third one, e.g. two votes with the total.
     */
    settled(change: Change, settled: SettledCall): void {
      const own = flightOf(change, settled);
      if (own) {
        settledFlights = [...settledFlights, own];
      }
      prune();
    },
  };
}
