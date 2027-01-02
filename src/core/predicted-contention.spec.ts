import { TestBed } from '@angular/core/testing';
import { nextTask } from '../testing/mutation';
import { ada, bob, controlledMutation, fakeSource, resolved, settled, view, type User } from '../testing/predicted';
import { mutation } from './mutation';
import { mutationQueue } from './mutation-queue';
import { predictedResource } from './predicted';
import { insert, remove, update } from './predicted-changes';

describe('calls in flight at the same time', () => {
  it('keeps a later rename visible when an older overlap still awaits reload', async () => {
    const { source, reload } = fakeSource(resolved([ada, bob]));
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref)]);
    const robert = { id: 'b', name: 'Robert' };
    const latest = { id: 'a', name: 'third' };

    // Slow, and on another entity: the reload the overlap asks for waits for it.
    void rename.ref.mutate(robert);
    void rename.ref.mutate({ id: 'a', name: 'first' });
    void rename.ref.mutate({ id: 'a', name: 'second' });
    await rename.succeedLatest();
    await rename.succeedLatest();

    void rename.ref.mutate(latest);
    await rename.succeedLatest();
    expect(users.value()).toEqual([latest, robert]);
    await settled(rename.succeed());
    expect(reload).toHaveBeenCalledOnce();
    expect(users.value()).toEqual([latest, robert]);
  });

  it('tells a call from an earlier one with the same input: an overlap on its entity still reloads', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada, bob]));
    const rename = controlledMutation<User>();
    const promote = controlledMutation<User>();
    view(source, [update(rename.ref), update(promote.ref)]);
    const draft = { id: 'a', name: 'Ada L.' };

    // A call on another entity stays pending: the view isn't idle between the two renames.
    void promote.ref.mutate({ id: 'b', name: 'Bob!' });
    void rename.ref.mutate(draft);
    await rename.succeed();
    expect(write).toHaveBeenCalledOnce();

    void promote.ref.mutate({ id: 'a', name: 'Ada P.' });
    void rename.ref.mutate(draft);
    await rename.succeed();
    await promote.succeed();
    await settled(promote.succeed());

    expect(write).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('writes nothing when calls overlap, since their responses may land out of order, and reloads once', async () => {
    const { source, snapshot, reload, update: write } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref)]);
    const older = { id: 'a', name: 'Ada L.' };
    const newer = { id: 'a', name: 'Ada Lovelace' };

    void rename.ref.mutate(older);
    void rename.ref.mutate(newer);
    // The newer call's response lands first, then the older one's.
    await settled(rename.succeedLatest());
    expect(users.value()).toEqual([newer]);
    await settled(rename.succeed());

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
    expect(users.value()).toEqual([newer]);
    snapshot.set(resolved([older]));
    expect(users.value()).toEqual([older]);
  });

  it('writes each response of a queue on one entity: a call leaves once the previous one landed', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>({ concurrency: 'queue' });
    const users = view(source, [update(rename.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'first' });
    void rename.ref.mutate({ id: 'a', name: 'second' });
    await nextTask();
    await settled(rename.succeed());
    expect(source.value()).toEqual([{ id: 'a', name: 'first' }]);
    expect(users.value()).toEqual([{ id: 'a', name: 'second' }]);
    await settled(rename.succeed());

    expect(write).toHaveBeenCalledTimes(2);
    expect(source.value()).toEqual([{ id: 'a', name: 'second' }]);
    expect(reload).not.toHaveBeenCalled();
  });

  it('writes each response of mutations sharing a queue per entity, with no request', async () => {
    const { source, reload } = fakeSource(resolved([ada, bob]));
    const queue = mutationQueue();
    const rename = controlledMutation<User>({ concurrency: { mode: 'queue', queue, key: (user) => user.id } });
    const del = controlledMutation<string, void>({ concurrency: { mode: 'queue', queue, key: (id) => id } });
    view(source, [update(rename.ref), remove(del.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    void del.ref.mutate('a');
    void rename.ref.mutate({ id: 'b', name: 'Robert' });
    await nextTask();
    await settled(rename.succeedLatest());
    await settled(rename.succeed());
    await settled(del.succeed());

    expect(source.value()).toEqual([{ id: 'b', name: 'Robert' }]);
    expect(reload).not.toHaveBeenCalled();
  });

  it('writes nothing for a call already pending when the view was created: it missed when the call left', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    view(source, [update(rename.ref)]);
    void rename.ref.mutate({ id: 'a', name: 'Ada Lovelace' });

    await settled(rename.succeedLatest());
    await settled(rename.succeed());

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads for a slow response when a newer write settled before the view was created', async () => {
    const newer = { id: 'a', name: 'Ada Lovelace' };
    const rename = controlledMutation<User>();
    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    void rename.ref.mutate(newer);
    await rename.succeedLatest();
    const { source, snapshot, reload, update: write } = fakeSource(resolved([newer]));
    const users = view(source, [update(rename.ref)]);

    await settled(rename.succeed());

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
    snapshot.set(resolved([newer]));
    expect(users.value()).toEqual([newer]);
  });

  it('writes nothing for overlapping upserts already pending when the view was created', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const save = controlledMutation<User>();
    void save.ref.mutate(bob);
    void save.ref.mutate({ id: 'c', name: 'Cleo' });
    view(source, [insert(save.ref), update(save.ref)]);

    await settled(save.succeed());
    expect(write).not.toHaveBeenCalled();
    await settled(save.succeed());

    expect(reload).toHaveBeenCalledOnce();
  });

  it('writes the response of a call that a call aborted in flight overlapped, then reloads for the aborted one', async () => {
    const { source, reload } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    const other = controlledMutation<User>();
    view(source, [update(rename.ref), update(other.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    void other.ref.mutate({ id: 'a', name: 'Ada again' }).catch(() => undefined);
    other.ref.reset();
    await settled(rename.succeed());
    // Its response lands later, and changes nothing.
    await settled(other.succeed());

    expect(source.value()).toEqual([{ id: 'a', name: 'Ada L.' }]);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads after a mutationFn that throws before returning: the call never left', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const rename = TestBed.runInInjectionContext(() =>
      mutation({
        mutationFn: (_user: User): Promise<User> => {
          throw new Error('invalid');
        },
      }),
    );
    view(source, [update(rename)]);

    await rename.mutate({ id: 'a', name: 'Ada L.' }).catch(() => undefined);
    TestBed.tick();

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads after a mutationFn that throws before returning, while another call is in flight', async () => {
    const { source, reload } = fakeSource(resolved([ada, bob]));
    const slow = controlledMutation<User>();
    const rename = TestBed.runInInjectionContext(() =>
      mutation((_user: User): Promise<User> => {
        throw new Error('invalid');
      }),
    );
    view(source, [update(slow.ref), update(rename)]);

    void slow.ref.mutate({ id: 'b', name: 'Bob M.' });
    await rename.mutate({ id: 'a', name: 'Ada L.' }).catch(() => undefined);
    await settled(slow.succeed());

    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads when overlapping updates of different entities are answered with the same third one, e.g. subtasks with their parent', async () => {
    const subtasks = [{ id: 'design', name: 'Design' }, { id: 'build', name: 'Build' }];
    const parent = (name: string): User => ({ id: 'parent', name });
    const { source, reload } = fakeSource(resolved([...subtasks, parent('Release: 0/2 done')]));
    const complete = controlledMutation<User>();
    view(source, [update(complete.ref)]);

    void complete.ref.mutate({ id: 'design', name: 'Design ✓' });
    void complete.ref.mutate({ id: 'build', name: 'Build ✓' });
    // The server completed `design` first, but its response lands last.
    await settled(complete.succeedLatestWith(parent('Release: 2/2 done')));
    await settled(complete.succeedWith(parent('Release: 1/2 done')));

    expect(source.value()).toEqual([...subtasks, parent('Release: 2/2 done')]);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('remembers a completed write when a slow response later reaches its key, even across mutations', async () => {
    const { source, reload } = fakeSource(resolved([ada, bob]));
    const slow = controlledMutation<User>();
    const fast = controlledMutation<User>();
    view(source, [update(slow.ref), update(fast.ref)]);

    // Both calls have rank zero in their mutation. Only the response reveals the overlap on Bob.
    void slow.ref.mutate(ada);
    void fast.ref.mutate(bob);
    const latest = { id: 'b', name: 'Robert' };
    await settled(fast.succeedWith(latest));
    expect(source.value()).toEqual([ada, latest]);

    await settled(slow.succeedWith(bob));
    expect(source.value()).toEqual([ada, latest]);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('writes the responses of two calls in a row on one entity, while an older call on another is in flight', async () => {
    const { source, reload } = fakeSource(resolved([ada, bob]));
    const slow = controlledMutation<User>();
    const rename = controlledMutation<User>();
    view(source, [update(slow.ref), update(rename.ref)]);

    void slow.ref.mutate({ id: 'b', name: 'Bob M.' });
    void rename.ref.mutate({ id: 'a', name: 'Ada K.' });
    await settled(rename.succeed());
    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    await settled(rename.succeed());
    await settled(slow.succeed());

    expect(reload).not.toHaveBeenCalled();
    expect(source.value()).toEqual([{ id: 'a', name: 'Ada L.' }, { id: 'b', name: 'Bob M.' }]);
  });

  it('writes each response when overlapping calls touch different entities, with no request', async () => {
    const { source, reload } = fakeSource(resolved([ada, bob]));
    const rename = controlledMutation<User>();
    const del = controlledMutation<string, void>();
    view(source, [update(rename.ref), remove(del.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    void rename.ref.mutate({ id: 'b', name: 'Robert' });
    void del.ref.mutate('c');
    await settled(rename.succeedLatest());
    await settled(del.succeed());
    await settled(rename.succeed());

    expect(source.value()).toEqual([{ id: 'a', name: 'Ada L.' }, { id: 'b', name: 'Robert' }]);
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([[null], [true], ['deleted']])('writes overlapping removes of different entities both answered %s, with no request', async (answer) => {
    const { source, reload } = fakeSource(resolved([ada, bob]));
    const del = controlledMutation<string, unknown>();
    view(source, [remove(del.ref)]);

    void del.ref.mutate('a');
    void del.ref.mutate('b');
    await settled(del.succeedWith(answer));
    await settled(del.succeedWith(answer));

    expect(source.value()).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
  });

  it('writes nothing for overlapping creations: the server decides their order in the list', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const create = controlledMutation<User>();
    const users = view(source, [insert(create.ref)]);

    void create.ref.mutate(bob);
    void create.ref.mutate({ id: 'c', name: 'Cy' });
    await settled(create.succeed());
    await settled(create.succeed());

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
    expect(users.value()).toEqual([ada, bob, { id: 'c', name: 'Cy' }]);
  });

  it('writes nothing when calls overlap on an object resource, which is one entity, and reloads once', async () => {
    const { source, reload, update: write } = fakeSource(resolved<User>(ada));
    const rename = controlledMutation<Partial<User>>();
    const rest = controlledMutation<Partial<User>>();
    TestBed.runInInjectionContext(() => predictedResource(source, { key: 'id', mutations: [update(rename.ref), update(rest.ref)] }));

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    void rest.ref.mutate({ id: 'a', name: 'Ada Lovelace' });
    await settled(rename.succeed());
    await settled(rest.succeed());

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });
});
