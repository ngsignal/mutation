import { ChangeDetectionStrategy, Component } from '@angular/core';
import { mutation, mutationQueue } from '@ngsignal/mutation';
import { ActivityLog } from '../../shared/activity-log';
import { createFakeTodoServer } from '../../shared/fake-api';

@Component({
  selector: 'app-rename-then-delete-demo',
  imports: [ActivityLog],
  templateUrl: './rename-then-delete-demo.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RenameThenDeleteDemo {
  protected readonly parallelServer = createFakeTodoServer();
  protected readonly queuedServer = createFakeTodoServer();

  protected readonly renameParallel = mutation<string, string, Error>((title, abortSignal) =>
    this.parallelServer.rename(title, abortSignal),
  );
  protected readonly removeParallel = mutation<void, void, Error>((_input, abortSignal) =>
    this.parallelServer.remove(abortSignal),
  );

  // In an app, create it in a root service so that every component writing todos shares it.
  // #region code
  private readonly todoWrites = mutationQueue();
  // #endregion

  // #region code
  protected readonly renameQueued = mutation<string, string, Error>(
    (title, abortSignal) => this.queuedServer.rename(title, abortSignal),
    { concurrency: { mode: 'queue-latest', queue: this.todoWrites, debounce: 250 } },
  );
  // #endregion
  // #region code
  protected readonly removeQueued = mutation<void, void, Error>(
    (_input, abortSignal) => this.queuedServer.remove(abortSignal),
    { concurrency: this.todoWrites },
  );
  // #endregion

  protected rename(title: string): void {
    this.renameParallel.mutate(title);
    this.renameQueued.mutate(title);
  }

  protected remove(): void {
    this.removeParallel.mutate();
    this.removeQueued.mutate();
  }
}
