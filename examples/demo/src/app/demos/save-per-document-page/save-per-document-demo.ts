import { ChangeDetectionStrategy, Component } from '@angular/core';
import { mutation, mutationQueue } from '@ngsignal/mutation';
import { ActivityLog } from '../../shared/activity-log';
import { Draft, createFakeDocumentServer } from '../../shared/fake-api';

@Component({
  selector: 'app-save-per-document-demo',
  imports: [ActivityLog],
  templateUrl: './save-per-document-demo.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SavePerDocumentDemo {
  protected readonly server = createFakeDocumentServer();
  // #region code
  private readonly documentWrites = mutationQueue();
  // #endregion
  private edits = 0;

  // #region code
  protected readonly save = mutation<Draft, void, Error>(
    (draft, abortSignal) => this.server.save(draft, abortSignal),
    { concurrency: { queue: this.documentWrites, key: (draft) => draft.docId } },
  );
  // #endregion

  // #region code
  protected readonly swap = mutation<void, void>(
    (_, signal) => this.server.swap(signal),
    { concurrency: { queue: this.documentWrites, keys: () => ['A', 'B'] } },
  );

  // No key: waits for the saves of every document, and the saves made after it wait for it.
  protected readonly removeAll = mutation<void, void, Error>(
    (_input, abortSignal) => this.server.removeAll(abortSignal),
    { concurrency: this.documentWrites },
  );
  // #endregion

  protected edit(docId: Draft['docId']): void {
    this.save.mutate({ docId, content: `edit ${++this.edits}` });
  }
}
