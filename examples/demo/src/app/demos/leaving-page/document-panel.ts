import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { MutationScope, mutation, provideMutationScope } from '@ngsignal/mutation';
import type { Draft, createFakeDocumentServer } from '../../shared/fake-api';

@Component({
  selector: 'app-document-panel',
  templateUrl: './document-panel.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // #region code
  // A scope of its own, nested in the route's: its calls count in both.
  providers: [provideMutationScope()],
  // #endregion
})
export class DocumentPanel {
  readonly docId = input.required<Draft['docId']>();
  readonly server = input.required<ReturnType<typeof createFakeDocumentServer>>();

  // #region code
  // This panel's scope, the closest one.
  protected readonly scope = inject(MutationScope);

  protected readonly save = mutation(
    (content: string, abortSignal) => this.server().save({ docId: this.docId(), content }, abortSignal),
    { concurrency: 'queue-latest' },
  );
  // #endregion
}
