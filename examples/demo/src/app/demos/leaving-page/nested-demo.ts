import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MutationScope } from '@ngsignal/mutation';
import { ActivityLog } from '../../shared/activity-log';
import { createFakeDocumentServer } from '../../shared/fake-api';
import { DocumentPanel } from './document-panel';

@Component({
  selector: 'app-nested-demo',
  imports: [ActivityLog, DocumentPanel],
  templateUrl: './nested-demo.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NestedDemo {
  protected readonly server = createFakeDocumentServer();

  // #region code
  // The route's scope: it counts the calls of the panels' scopes too.
  protected readonly pageScope = inject(MutationScope);
  // #endregion
}
