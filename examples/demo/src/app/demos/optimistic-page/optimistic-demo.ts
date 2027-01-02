import { ChangeDetectionStrategy, Component, resource } from '@angular/core';
import { mutation, mutationQueue, predictedResource, remove, update } from '@ngsignal/mutation';
import { ActivityLog } from '../../shared/activity-log';
import { User, createFakeUserServer } from '../../shared/fake-api';

@Component({
  selector: 'app-optimistic-demo',
  imports: [ActivityLog],
  templateUrl: './optimistic-demo.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OptimisticDemo {
  protected readonly server = createFakeUserServer();

  // #region code
  // One queue per user: a call leaves once the previous one on that user answered.
  private readonly writes = mutationQueue();

  protected readonly deleteUser = mutation<User, void, Error>(
    (user, abortSignal) => this.server.deleteUser(user, abortSignal),
    { concurrency: { mode: 'queue', queue: this.writes, key: (user) => user.id } },
  );

  protected readonly renameUser = mutation<User, User, Error>(
    (user, abortSignal) => this.server.renameUser(user, abortSignal),
    { concurrency: { mode: 'queue', queue: this.writes, key: (user) => user.id } },
  );

  private readonly source = resource({
    loader: ({ abortSignal }) => this.server.fetchUsers(abortSignal),
    defaultValue: [],
  });

  // The only resource the template reads: the calls applied, then the server's answers written in.
  protected readonly users = predictedResource(this.source, {
    key: 'id',
    mutations: [update(this.renameUser), remove(this.deleteUser)],
  });
  // #endregion
}
