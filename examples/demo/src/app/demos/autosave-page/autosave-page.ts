import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CodeBlock } from '../../shared/code-block';
import { Restartable } from '../../shared/restartable';
import { AutosaveDemo } from './autosave-demo';
import html from './autosave-demo.html' with { loader: 'text' };
// @ts-expect-error: imported as text, see text-imports.d.ts
import ts from './autosave-demo.ts' with { loader: 'text' };
// @ts-expect-error: imported as text, see text-imports.d.ts
import guard from './leave-guard.ts' with { loader: 'text' };

@Component({
  selector: 'app-autosave-page',
  imports: [Restartable, AutosaveDemo, CodeBlock, RouterLink],
  templateUrl: './autosave-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AutosavePage {
  protected readonly debounceChoices = [0, 300, 500, 1000];
  protected readonly debounce = signal(0);
  protected readonly code = { ts: ts as string, html, guard: guard as string };
}
