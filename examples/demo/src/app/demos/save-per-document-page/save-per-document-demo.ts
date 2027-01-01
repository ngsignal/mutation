import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { mutation, mutationQueue, wasNeverSent } from '@ngsignal/mutation';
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
  private readonly documentWrites = mutationQueue({ capacity: 3 });
  protected readonly lastRefusal = signal('—');
  private edits = 0;

  protected readonly save = mutation<Draft, void, Error>(
    (draft, abortSignal) => this.server.save(draft, abortSignal),
    { concurrency: { queue: this.documentWrites, key: (draft) => draft.docId } },
  );
  // #endregion

  // #region code
  // No key: waits for the saves of every document, and the saves made after it wait for it.
  protected readonly removeAll = mutation<void, void, Error>(
    (_input, abortSignal) => this.server.removeAll(abortSignal),
    { concurrency: this.documentWrites },
  );

  protected edit(docId: Draft['docId']): void {
    const draft = { docId, content: `edit ${++this.edits}` };
    this.save.mutate(draft).catch((error) => this.report(error, `Save ${docId} (${draft.content})`));
  }

  protected clear(): void {
    this.removeAll.mutate().catch((error) => this.report(error, 'Delete all'));
  }

  private report(error: unknown, action: string): void {
    if (wasNeverSent(error) && error instanceof DOMException && error.message === 'QueueFull') {
      this.lastRefusal.set(`${action} — QueueFull, never sent`);
    }
  }
  // #endregion
}
