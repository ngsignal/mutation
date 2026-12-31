import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, linkedSignal } from '@angular/core';
import { httpMutation } from '@ngsignal/mutation/http';
import { ActivityLog } from '../../shared/activity-log';
import { Doc, createFakeDocServer } from '../../shared/fake-http-backend';

@Component({
  selector: 'app-late-writes-demo',
  imports: [ActivityLog],
  templateUrl: './late-writes-demo.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LateWritesDemo {
  protected readonly uncheckedServer = createFakeDocServer('/api/docs/unchecked');
  protected readonly checkedServer = createFakeDocServer('/api/docs/checked');
  private edits = 0;

  // #region code
  // The queue sends the saves in order, but can't choose when the server applies them.
  protected readonly saveUnchecked = httpMutation<Doc, Doc>(
    (doc) => ({ method: 'PUT', url: '/api/docs/unchecked', body: doc, timeout: 1000 }),
    { concurrency: 'queue' },
  );

  protected readonly doc = httpResource<Doc>(() => '/api/docs/checked');

  /** The version the next save replaces: from the GET, then from each save. `""` matches none. */
  private readonly etag = linkedSignal<string | null | undefined, string>({
    source: () => this.doc.headers()?.get('ETag'),
    computation: (etag, previous) => etag ?? previous?.value ?? '""',
  });

  protected readonly saveChecked = httpMutation<Doc, Doc>(
    (doc) => ({
      method: 'PUT',
      url: '/api/docs/checked',
      body: doc,
      headers: { 'If-Match': this.etag() },
      timeout: 1000,
    }),
    {
      concurrency: 'queue',
      onSuccess: (_doc, _input, { response }) =>
        this.etag.set(response?.headers.get('ETag') ?? this.etag()),
    },
  );
  // #endregion

  protected saveTwice(): void {
    this.uncheckedServer.stallNextSave();
    this.checkedServer.stallNextSave();
    for (const text of [`edit ${++this.edits}`, `edit ${++this.edits}`]) {
      this.saveUnchecked.mutate({ text });
      this.saveChecked.mutate({ text });
    }
  }
}
