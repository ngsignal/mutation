import { TestBed } from '@angular/core/testing';
import * as fc from 'fast-check';
import type { MutationOptions, MutationQueue } from '../src/index';
import { numRuns, versions, type Library } from './versions';

interface Write {
  readonly doc: string | number;
  readonly name: string;
  /** How many calls its `onSuccess` makes. */
  readonly chained: number;
}

type Concurrency = MutationOptions<Write, string>['concurrency'];

const key = (write: Write) => write.doc;
const perMutation = (mutation: number) => `mutation ${mutation}`;
const perKey = (mutation: number, { doc }: Write) => `mutation ${mutation}, key ${doc}`;

interface Mode {
  readonly concurrency: (queue: MutationQueue, mutation: number) => Concurrency;
  /** The calls whose order is promised. Two calls of different lanes may leave in any order. */
  readonly laneOf: (mutation: number, write: Write) => string;
}

const modes: Record<string, Mode> = {
  parallel: { concurrency: () => 'parallel', laneOf: perMutation },
  drop: { concurrency: () => 'drop', laneOf: perMutation },
  'drop, key': { concurrency: () => ({ mode: 'drop', key }), laneOf: perMutation },
  queue: { concurrency: () => 'queue', laneOf: perMutation },
  'queue-latest': { concurrency: () => 'queue-latest', laneOf: perMutation },
  'queue-latest, debounce': { concurrency: () => ({ mode: 'queue-latest', debounce: 300 }), laneOf: perMutation },
  'queue-latest, debounce, maxWait': {
    concurrency: () => ({ mode: 'queue-latest', debounce: 300, maxWait: 400 }),
    laneOf: perMutation,
  },
  'queue-latest, key': { concurrency: () => ({ mode: 'queue-latest', key }), laneOf: perKey },
  'queue-latest, key, debounce': { concurrency: () => ({ mode: 'queue-latest', key, debounce: 300 }), laneOf: perKey },
  'shared queue': { concurrency: (queue) => queue, laneOf: () => 'shared' },
  'shared queue, key': { concurrency: (queue) => ({ mode: 'queue', queue, key }), laneOf: (_, { doc }) => `key ${doc}` },
  'shared queue, key, one queue-latest': {
    concurrency: (queue, mutation) => (mutation === 0 ? { mode: 'queue-latest', queue, key, debounce: 300 } : { mode: 'queue', queue, key }),
    laneOf: (_, { doc }) => `key ${doc}`,
  },
};

const stepArb = fc.record({
  kind: fc.constantFrom('mutate', 'mutate', 'mutate', 'mutate', 'succeed', 'succeed', 'fail', 'reset', 'wait'),
  mutation: fc.constantFrom(0, 1),
  // Odd keys on purpose: `NaN` and the two zeros compare like in a Map.
  doc: fc.constantFrom<string | number>('A', 'A', 'B', 'B', '1', 1, NaN, 0, -0),
  chained: fc.constantFrom(0, 0, 0, 1, 2),
  pick: fc.nat(5),
  delay: fc.constantFrom(0, 50, 150, 300),
});
type Step = typeof stepArb extends fc.Arbitrary<infer T> ? T : never;

/** What a caller sees: the writes sent and the callbacks of each lane, the signals after each step, each promise. */
async function play({ mutation, mutationQueue, wasNeverSent }: Library, mode: string, steps: readonly Step[], ignoresAbort: boolean) {
  const { concurrency, laneOf } = modes[mode];
  const signals: string[] = [];
  const outcomes: string[] = [];
  const lanes: Record<string, string[]> = {};
  const inFlight: { name: string; succeed: () => void; fail: () => void }[] = [];
  const queue = mutationQueue();
  const log = (index: number, write: Write, event: string) => (lanes[laneOf(index, write)] ??= []).push(`${event} ${write.name}`);
  /** By name: the same pick answers the same call, whatever the order independent calls left in. */
  const takeInFlight = (pick: number) => {
    inFlight.sort((one, other) => (one.name < other.name ? -1 : 1));
    return inFlight.splice(pick % (inFlight.length || 1), 1)[0] as (typeof inFlight)[number] | undefined;
  };

  const refs = [0, 1].map((index) =>
    TestBed.runInInjectionContext(() =>
      mutation<Write, string>({
        concurrency: concurrency(queue, index),
        mutationFn: (write, abortSignal) =>
          new Promise((resolve, reject) => {
            const { name } = write;
            log(index, write, 'sent');
            inFlight.push({ name, succeed: () => resolve(name), fail: () => reject(new Error(`refused ${name}`)) });
            if (!ignoresAbort) abortSignal.addEventListener('abort', () => reject(abortSignal.reason));
          }),
        onSuccess: (_, write, { isLatest }) => {
          log(index, write, `success, latest: ${isLatest},`);
          for (let n = 0; n < write.chained; n++) call(index, { ...write, name: `${write.name}.${n}`, chained: 0 });
        },
        onError: (_, write, { isLatest }) => log(index, write, `error, latest: ${isLatest},`),
      }),
    ),
  );

  function call(index: number, write: Write): void {
    refs[index].mutate(write).then(
      () => outcomes.push(`${write.name} resolved`),
      (error: Error) => outcomes.push(`${write.name} ${error.message} ${wasNeverSent(error)}`),
    );
  }

  vi.useFakeTimers();
  try {
    for (const [index, step] of steps.entries()) {
      if (step.kind === 'mutate') call(step.mutation, { doc: step.doc, name: `${step.mutation}/${String(step.doc)}/${index}`, chained: step.chained });
      if (step.kind === 'reset') refs[step.mutation].reset();
      if (step.kind === 'succeed' || step.kind === 'fail') takeInFlight(step.pick)?.[step.kind]();
      // Several calls in a row stay in one task.
      if (step.kind !== 'mutate' || step.delay > 0) await vi.advanceTimersByTimeAsync(step.delay);
      signals.push(...refs.map((ref) => `${ref.status()} ${ref.value()} [${ref.pendingInputs().map(({ name }) => name)}]`));
    }
    while (refs.some((ref) => ref.isPending()) || inFlight.length > 0) {
      takeInFlight(0)?.succeed();
      await vi.advanceTimersByTimeAsync(300);
    }
    return { signals, lanes, outcomes: outcomes.sort(), end: refs.map((ref) => `${ref.status()} ${ref.value()}`) };
  } finally {
    vi.useRealTimers();
  }
}

it.each(Object.keys(modes))('behaves the same: %s', async (mode) => {
  await fc.assert(
    fc.asyncProperty(fc.array(stepArb, { minLength: 2, maxLength: 25 }), fc.boolean(), async (steps, ignoresAbort) => {
      expect(await play(versions.current, mode, steps, ignoresAbort)).toEqual(await play(versions.base, mode, steps, ignoresAbort));
    }),
    { numRuns },
  );
});
