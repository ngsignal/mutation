import { ChangeDetectionStrategy, Component, Injector, OnInit, inject, input } from '@angular/core';
import { MutationRef, mutation, mutationQueue } from '@ngsignal/mutation';
import { ActivityLog } from '../../shared/activity-log';
import { Draft, createFakeDocumentServer } from '../../shared/fake-api';

@Component({
  selector: 'app-autosave-demo',
  imports: [ActivityLog],
  templateUrl: './autosave-demo.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AutosaveDemo implements OnInit {
  /** The page's Debounce field, which recreates this demo when it changes. */
  readonly debounce = input.required<number>();
  protected readonly server = createFakeDocumentServer();
  private readonly injector = inject(Injector);
  protected save!: MutationRef<Draft, void>;
  // #region code
  private readonly docWrites = mutationQueue();
  // The same queue: a delete waits for the saves made before it. Without a key, it waits for every document.
  protected readonly removeAll = mutation<void, void>(
    (_, abortSignal) => this.server.removeAll(abortSignal),
    { concurrency: this.docWrites },
  );
  // #endregion

  ngOnInit(): void {
    // #region code
    // Each call carries the whole document, so a replaced call loses nothing. With the key, editing
    // one document never replaces the waiting save of the other.
    // `debounce: 0` is plain 'queue-latest'. The mutation reads it once, when created.
    // `maxWait`: a save leaves after 3 s even if you never stop typing.
    this.save = mutation<Draft, void>(
      (draft, abortSignal) => this.server.save(draft, abortSignal),
      {
        concurrency: {
          mode: 'queue-latest',
          queue: this.docWrites,
          debounce: this.debounce(),
          maxWait: 3000,
          key: (draft) => draft.docId,
        },
        injector: this.injector,
      },
    );
    // #endregion
  }
}
