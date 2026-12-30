import { ChangeDetectionStrategy, Component, Injector, OnInit, inject, input } from '@angular/core';
import { MutationRef, mutation } from '@ngsignal/mutation';
import { ActivityLog } from '../../shared/activity-log';
import { createFakeDocumentServer } from '../../shared/fake-api';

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
  protected save!: MutationRef<string, void>;

  ngOnInit(): void {
    // #region code
    // Each call carries the whole document, so a replaced call loses nothing.
    // `debounce: 0` is plain 'queue-latest'. The mutation reads it once, when created.
    this.save = mutation<string, void>(
      (content, abortSignal) => this.server.save({ docId: 'A', content }, abortSignal),
      {
        concurrency: { mode: 'queue-latest', debounce: this.debounce() },
        injector: this.injector,
      },
    );
    // #endregion
  }
}
