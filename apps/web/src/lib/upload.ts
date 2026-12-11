import type { PresignedUpload } from '@stratosfera/shared';
import { ApiError } from './api-client';

/**
 * PUTs a file to a presigned URL (S3 / R2 or the same-origin dev endpoint)
 * with upload progress. XHR is used because fetch has no upload progress.
 * No cookies are sent: the signed URL is the only credential.
 */
export function putPresigned(
  upload: PresignedUpload,
  file: Blob,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(upload.method, upload.url);
    xhr.withCredentials = false;
    for (const [name, value] of Object.entries(upload.headers)) xhr.setRequestHeader(name, value);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(1);
        resolve();
        return;
      }
      reject(
        new ApiError({
          status: xhr.status,
          code:
            xhr.status === 413
              ? 'PAYLOAD_TOO_LARGE'
              : xhr.status === 403
                ? 'FORBIDDEN'
                : 'INTERNAL_ERROR',
          message:
            xhr.status === 403
              ? 'The upload link expired. Please try again.'
              : xhr.status === 413
                ? 'The file is too large.'
                : `Upload failed (${String(xhr.status)}).`,
        }),
      );
    };
    xhr.onerror = () => {
      reject(
        new ApiError({
          status: 0,
          code: 'NETWORK_ERROR',
          message: 'Upload failed — check your connection and try again.',
        }),
      );
    };
    xhr.onabort = () => {
      reject(new DOMException('Upload cancelled', 'AbortError'));
    };
    if (signal !== undefined) {
      if (signal.aborted) {
        reject(new DOMException('Upload cancelled', 'AbortError'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => {
          xhr.abort();
        },
        { once: true },
      );
    }
    xhr.send(file);
  });
}
