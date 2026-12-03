import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { ActivityLog } from '../../shared/activity-log';
import { createFakeCustomerServer } from '../../shared/fake-api';
import { CustomerDialog } from './customer-dialog';

@Component({
  selector: 'app-customer-demo',
  imports: [ActivityLog, CustomerDialog],
  templateUrl: './customer-demo.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CustomerDemo {
  protected readonly server = createFakeCustomerServer();
  protected readonly open = signal(false);
}
