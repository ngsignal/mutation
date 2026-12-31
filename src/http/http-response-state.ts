import {
  HttpErrorResponse,
  HttpEventType,
  type HttpEvent,
  type HttpHeaders,
  type HttpProgressEvent,
  type HttpResponseBase,
} from '@angular/common/http';
import { signal } from '@angular/core';
import type { PartialObserver } from 'rxjs';
import { signalNamer } from '../core/mutation-adapter.js';

/** What `httpMutation()` adds to a call's callback context, filled from its events. */
export interface HttpCallContext {
  response: HttpResponseBase | undefined;
}

/** The HTTP signals of `HttpMutationRef`, fed by the latest request sent. */
export function createHttpResponseState(debugName: string | undefined) {
  const named = signalNamer(debugName);
  const uploadProgress = signal<HttpProgressEvent | undefined>(undefined, named('uploadProgress'));
  const downloadProgress = signal<HttpProgressEvent | undefined>(undefined, named('downloadProgress'));
  const statusCode = signal<number | undefined>(undefined, named('statusCode'));
  const headers = signal<HttpHeaders | undefined>(undefined, named('headers'));
  let generation = 0;

  /** Empties the signals. A request sent before no longer writes them. */
  function clear(): void {
    generation++;
    uploadProgress.set(undefined);
    downloadProgress.set(undefined);
    statusCode.set(undefined);
    headers.set(undefined);
  }

  function recordResponse(response: HttpResponseBase): void {
    statusCode.set(response.status);
    headers.set(response.headers);
  }

  function recordEvent(event: HttpEvent<unknown>): void {
    switch (event.type) {
      case HttpEventType.UploadProgress:
        uploadProgress.set(event);
        break;
      case HttpEventType.DownloadProgress:
        downloadProgress.set(event);
        break;
      case HttpEventType.Response:
        recordResponse(event);
        break;
    }
  }

  return {
    signals: {
      uploadProgress: uploadProgress.asReadonly(),
      downloadProgress: downloadProgress.asReadonly(),
      statusCode: statusCode.asReadonly(),
      headers: headers.asReadonly(),
    },
    clear,
    /** Observes a request: always fills its `context`, and writes the signals until the next `clear()`. */
    recorder(context: HttpCallContext): PartialObserver<HttpEvent<unknown>> {
      const callGeneration = generation;
      const isCurrent = () => callGeneration === generation;
      return {
        next: (event) => {
          if (event.type === HttpEventType.Response) context.response = event;
          if (isCurrent()) recordEvent(event);
        },
        error: (error: unknown) => {
          if (!(error instanceof HttpErrorResponse)) return;
          context.response = error;
          if (isCurrent()) recordResponse(error);
        },
      };
    },
  };
}
