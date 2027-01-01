import { ChangeDetectionStrategy, Component } from '@angular/core';

const DOCS_URL = 'https://github.com/ngsignal/mutation/blob/main/docs';

/**
 * Links to the repository, the npm package and the docs, at the top of the menu: under the brand on wider
 * screens, inside the collapsed menu on phones, whose top bar has no room left beside the button.
 */
@Component({
  selector: 'app-repo-links',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul role="list">
      <li>
        <a href="https://github.com/ngsignal/mutation" target="_blank" rel="noopener">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"
            />
          </svg>
          GitHub
          <span class="visually-hidden">(opens in a new tab)</span>
        </a>
      </li>
      <li>
        <a href="https://www.npmjs.com/package/@ngsignal/mutation" target="_blank" rel="noopener">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M1.763 0C.786 0 0 .786 0 1.763v20.474C0 23.214.786 24 1.763 24h20.474c.977 0 1.763-.786 1.763-1.763V1.763C24 .786 23.214 0 22.237 0zM5.13 5.323l13.837.019-.009 13.836h-3.464l.01-10.382h-3.456L12.04 19.17H5.113z"
            />
          </svg>
          npm
          <span class="visually-hidden">(opens in a new tab)</span>
        </a>
      </li>
      @for (doc of docs; track doc.url) {
        <li>
          <a [href]="doc.url" target="_blank" rel="noopener">
            {{ doc.label }}
            <span class="visually-hidden">(opens in a new tab)</span>
          </a>
        </li>
      }
    </ul>
  `,
  styles: `
    ul {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      margin: 0;
      padding: 0;
    }

    /* Reset the global list rows (styles.css): the links carry the layout */
    li {
      display: block;
      padding: 0;
      border-bottom: none;
    }

    a {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      min-height: 2.75rem;
      padding: 0.4rem 0.9rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-sm);
      color: var(--color-text-muted);
      font-weight: 600;
      text-decoration: none;
    }

    svg {
      flex: 0 0 auto;
      width: 1.1rem;
      height: 1.1rem;
      fill: currentColor;
    }

    @media (hover: hover) {
      a:hover {
        background: var(--color-bg);
        color: var(--color-text);
      }
    }

    /* Tablets and up: compact chips, as the sidebar's links are */
    @media (min-width: 48rem) {
      a {
        gap: 0.4rem;
        min-height: 0;
        padding: 0.3rem 0.65rem;
        font-size: 0.8rem;
      }

      svg {
        width: 1rem;
        height: 1rem;
      }
    }
  `,
})
export class RepoLinks {
  protected readonly docs = [
    { label: 'API', url: `${DOCS_URL}/API.md` },
    { label: 'Recipes', url: `${DOCS_URL}/RECIPES.md` },
  ];
}
