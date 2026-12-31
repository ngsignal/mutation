import {
  HttpErrorResponse,
  HttpEvent,
  HttpEventType,
  HttpHeaders,
  HttpInterceptorFn,
  HttpRequest,
  HttpResponse,
} from '@angular/common/http';
import { signal } from '@angular/core';
import { Observable, concatMap, from, of, throwError } from 'rxjs';
import { delay } from 'rxjs/operators';
import { createActivityLog } from './activity-log';
import { User } from './fake-api';

export interface UploadedAvatar {
  fileName: string;
  size: number;
}

let nextId = 3;

function readName(body: unknown): string {
  return (body as { name?: string } | null)?.name ?? '';
}

function created(user: User): HttpResponse<User> {
  return new HttpResponse({
    status: 201,
    statusText: 'Created',
    headers: new HttpHeaders({ Location: `/api/users/${user.id}` }),
    body: user,
  });
}

/** A few UploadProgress events sized on the real file, then the response. */
function simulateAvatarUpload(file: File): Observable<HttpEvent<UploadedAvatar>> {
  const steps = 5;
  const events: HttpEvent<UploadedAvatar>[] = Array.from({ length: steps }, (_, i) => ({
    type: HttpEventType.UploadProgress,
    loaded: Math.round((file.size * (i + 1)) / steps),
    total: file.size,
  }));
  events.push(
    new HttpResponse({ status: 201, statusText: 'Created', body: { fileName: file.name, size: file.size } }),
  );
  return from(events).pipe(concatMap((event) => of(event).pipe(delay(400))));
}

/** A few DownloadProgress events (only with reportProgress: true), then the file. */
function simulateCsvExport(reportProgress: boolean): Observable<HttpEvent<Blob>> {
  const file = new Blob(['id,name\n1,Ada Lovelace\n2,Alan Turing\n'], { type: 'text/csv' });
  const steps = 5;
  const progress: HttpEvent<Blob>[] = Array.from({ length: steps }, (_, i) => ({
    type: HttpEventType.DownloadProgress,
    loaded: Math.round((file.size * (i + 1)) / steps),
    total: file.size,
  }));
  const response = new HttpResponse({ status: 200, statusText: 'OK', body: file });
  const events = reportProgress ? [...progress, response] : [response];
  return from(events).pipe(concatMap((event) => of(event).pipe(delay(400))));
}

export interface Doc {
  text: string;
}

const docServers = new Map<string, (req: HttpRequest<unknown>) => Observable<HttpEvent<unknown>>>();

/**
 * A server holding one document at `url`, with an `ETag`. It checks `If-Match` as it writes, and
 * finishes a write even when the client has stopped waiting. Creating it again starts afresh.
 */
export function createFakeDocServer(url: string) {
  const text = signal('draft');
  const log = createActivityLog();
  let version = 1;
  let stallNext = false;

  function handle(req: HttpRequest<unknown>): HttpResponse<Doc> | HttpErrorResponse {
    if (req.method === 'PUT') {
      const doc = req.body as Doc;
      const expected = req.headers.get('If-Match');
      if (expected !== null && expected !== `"${version}"`) {
        log.add(`"${doc.text}" refused: 412, expected ${expected}, is "${version}"`);
        return new HttpErrorResponse({ status: 412, statusText: 'Precondition Failed', url });
      }
      version++;
      text.set(doc.text);
      log.add(`"${doc.text}" written, now version "${version}"`);
    }
    const headers = new HttpHeaders({ ETag: `"${version}"` });
    return new HttpResponse({ status: 200, body: { text: text() }, headers, url });
  }

  docServers.set(url, (req) => {
    const ms = stallNext && req.method === 'PUT' ? 3000 : 300;
    if (req.method === 'PUT') {
      stallNext = false;
      const expected = req.headers.get('If-Match');
      log.add(`PUT "${(req.body as Doc).text}"${expected ? `, If-Match ${expected}` : ''}`);
    }
    return new Observable((client) => {
      // Not cleared on unsubscribe: the server doesn't know that the client left.
      setTimeout(() => {
        const response = handle(req);
        if (response instanceof HttpErrorResponse) {
          client.error(response);
        } else {
          client.next(response);
          client.complete();
        }
      }, ms);
      // What HttpClient does with `timeout`, which an interceptor bypasses.
      const timer = setTimeout(() => {
        const error = new DOMException('Request timed out', 'TimeoutError');
        client.error(new HttpErrorResponse({ error, statusText: 'Request timeout', url }));
      }, req.timeout ?? 2 ** 31 - 1);
      return () => clearTimeout(timer);
    });
  });

  return {
    text: text.asReadonly(),
    log: log.entries,
    /** The next PUT takes 3 s instead of 0.3 s. */
    stallNextSave: () => {
      stallNext = true;
    },
  };
}

/** Stands in for a server behind `HttpClient`, with artificial delays. */
export const fakeHttpBackend: HttpInterceptorFn = (req, next) => {
  const docServer = docServers.get(req.url);
  if (docServer) {
    return docServer(req);
  }
  if (req.method !== 'POST') {
    return next(req);
  }

  switch (req.url) {
    case '/api/users': {
      const name = readName(req.body);
      if (name.trim().length === 0) {
        return throwError(
          () => new HttpErrorResponse({ status: 422, statusText: 'Name must not be empty', url: req.url }),
        ).pipe(delay(2000));
      }
      return of(created({ id: String(nextId++), name })).pipe(delay(2000));
    }
    // Answers with an outdated body shape, to show what parse() does with a contract mismatch.
    case '/api/users/outdated':
      return of(
        new HttpResponse({
          status: 201,
          statusText: 'Created',
          body: { userId: nextId++, fullName: readName(req.body) },
        }),
      ).pipe(delay(2000));
    case '/api/avatar': {
      const file = (req.body as FormData).get('avatar') as File;
      return simulateAvatarUpload(file);
    }
    case '/api/exports/users':
      return simulateCsvExport(req.reportProgress);
    // Plain-text body: the number of purged users.
    case '/api/users/purge-inactive':
      return of(new HttpResponse({ status: 200, statusText: 'OK', body: '2' })).pipe(delay(2000));
    default:
      return next(req);
  }
};
