import { resource, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import * as fc from 'fast-check';
import { numRuns, versions, type Library } from './versions';

interface Row {
  readonly id: string;
  /** Grows with each write the server applies, by this user or another one. */
  readonly version: number;
}

const stepArb = fc.record({
  kind: fc.constantFrom('rename', 'rename', 'rename', 'create', 'remove', 'apply', 'respond', 'respond', 'refuse', 'other user', 'reload', 'page', 'load', 'load', 'reset'),
  row: fc.constantFrom('a', 'b'),
  pick: fc.nat(4),
});
type Step = typeof stepArb extends fc.Arbitrary<infer T> ? T : never;

async function flush(): Promise<void> {
  for (let n = 0; n < 2; n++) {
    await new Promise((resolve) => setImmediate(resolve));
    TestBed.tick();
  }
}

/** What the view shows after each step, over a server whose loads and responses come in any order. */
async function play(library: Library, steps: readonly Step[], concurrency: 'parallel' | 'queue', viewAt: number) {
  const { mutation, predictedResource, insert, update, remove } = library;
  let version = 0;
  let loadCount = 0;
  let rows: readonly Row[] = [{ id: 'a', version }, { id: 'b', version }];
  const loads: (() => void)[] = [];
  const calls: { apply: () => void; respond: () => void; refuse: () => void }[] = [];
  const page = signal(0);

  const source = TestBed.runInInjectionContext(() =>
    resource({
      params: () => page(),
      loader: () => {
        loadCount++;
        return new Promise<readonly Row[]>((resolve) => loads.push(() => resolve(rows)));
      },
    }),
  );
  /** A write is applied once, when told to or at the latest with its response. */
  const write = <TInput>(onServer: (input: TInput) => unknown) =>
    TestBed.runInInjectionContext(() =>
      mutation<TInput, any>({
        concurrency,
        mutationFn: (input) =>
          new Promise((resolve, reject) => {
            let applied: { output: unknown } | undefined;
            const apply = () => void (applied ??= { output: onServer(input) });
            calls.push({ apply, respond: () => (apply(), resolve(applied?.output)), refuse: () => reject(new Error('refused')) });
          }),
      }),
    );
  const setRow = (id: string) => {
    rows = rows.map((row) => (row.id === id ? { id, version: ++version } : row));
    return rows.find((row) => row.id === id);
  };
  const renames = write<Row>(({ id }) => setRow(id));
  const creations = write<Row>(({ id }) => {
    const row = { id, version: ++version };
    rows = [...rows, row];
    return row;
  });
  const removals = write<string>((id) => void (rows = rows.filter((row) => row.id !== id)));
  const openView = () =>
    TestBed.runInInjectionContext(() =>
      predictedResource(source, { key: 'id', mutations: [insert(creations), update(renames), remove(removals)] }),
    );

  let view: ReturnType<typeof openView> | undefined;
  const shown: string[] = [];
  const takeOne = <T>(list: T[], pick: number) => list.splice(pick % (list.length || 1), 1)[0] as T | undefined;
  for (const [index, { kind, row, pick }] of steps.entries()) {
    if (index === viewAt) view = openView();
    if (kind === 'rename') void renames.mutate({ id: row, version: -index });
    if (kind === 'create') void creations.mutate({ id: `new ${index}`, version: -index });
    if (kind === 'remove') void removals.mutate(row);
    if (kind === 'apply') calls[pick % (calls.length || 1)]?.apply();
    if (kind === 'respond' || kind === 'refuse') takeOne(calls, pick)?.[kind]();
    if (kind === 'other user') setRow(row);
    if (kind === 'reload') source.reload();
    if (kind === 'page') page.update((current) => current + 1);
    if (kind === 'load') takeOne(loads, pick)?.();
    if (kind === 'reset') renames.reset();
    await flush();
    shown.push(`${view?.status()} ${JSON.stringify(view?.value())} after ${loadCount} loads`);
  }
  for (let n = 0; n < 40 && (calls.length > 0 || loads.length > 0); n++) {
    calls.shift()?.respond();
    loads.shift()?.();
    await flush();
  }
  return { shown, end: JSON.stringify(view?.value()), loadCount };
}

it.each(['parallel', 'queue'] as const)('shows the same rows and loads as often: %s', async (concurrency) => {
  await fc.assert(
    fc.asyncProperty(fc.array(stepArb, { minLength: 2, maxLength: 18 }), fc.constantFrom(0, 0, 2, 5), async (steps, viewAt) => {
      expect(await play(versions.current, steps, concurrency, viewAt)).toEqual(await play(versions.base, steps, concurrency, viewAt));
    }),
    { numRuns: Math.ceil(numRuns / 2) },
  );
});
