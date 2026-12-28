// Chromium 69 safe network client (fetch + XHR fallback with timeout)

export function isTizenRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    (typeof window.tizen !== 'undefined' ||
      (window.location && window.location.protocol === 'file:'))
  );
}

export function httpGetText(url: string, timeoutMs?: number): Promise<string> {
  var limit = timeoutMs && timeoutMs > 0 ? timeoutMs : 15000;
  return new Promise<string>((resolve, reject) => {
    var xhr = new XMLHttpRequest();
    var settled = false;
    var timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        xhr.abort();
      } catch (_e) {
        // ignore
      }
      reject(new Error('Request timed out after ' + Math.round(limit / 1000) + 's'));
    }, limit);

    xhr.onreadystatechange = () => {
      if (xhr.readyState !== 4 || settled) return;
      window.clearTimeout(timer);
      settled = true;
      if (xhr.status >= 200 && xhr.status < 400) {
        resolve(xhr.responseText || '');
      } else if (xhr.status === 0) {
        reject(new Error('Network/CORS error loading ' + url));
      } else {
        reject(new Error('HTTP ' + xhr.status));
      }
    };

    try {
      xhr.open('GET', url, true);
      xhr.send();
    } catch (err) {
      if (!settled) {
        window.clearTimeout(timer);
        settled = true;
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
  });
}

export async function httpGetJson<T>(url: string, timeoutMs?: number): Promise<T> {
  var raw = await httpGetText(url, timeoutMs);
  return JSON.parse(raw) as T;
}

export function probeStreamHealth(streamUrl: string, timeoutMs?: number): Promise<boolean> {
  if (!streamUrl || !streamUrl.trim()) return Promise.resolve(false);
  var limit = timeoutMs && timeoutMs > 0 ? timeoutMs : 4500;

  return new Promise<boolean>((resolve) => {
    var xhr = new XMLHttpRequest();
    var done = false;
    var finish = (ok: boolean) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      resolve(ok);
    };

    var timer = window.setTimeout(() => {
      try {
        xhr.abort();
      } catch (_e) {
        // ignore
      }
      finish(false);
    }, limit);

    xhr.onreadystatechange = () => {
      if (done) return;
      if (xhr.readyState === 2 || xhr.readyState === 3 || xhr.readyState === 4) {
        if (xhr.status >= 200 && xhr.status < 400) {
          try {
            xhr.abort();
          } catch (_e) {
            // ignore
          }
          finish(true);
        } else if (xhr.readyState === 4) {
          finish(false);
        }
      }
    };

    try {
      xhr.open('HEAD', streamUrl, true);
      xhr.send();
    } catch (_e) {
      finish(false);
    }
  }).then((headOk) => {
    if (headOk) return true;
    return new Promise<boolean>((resolve) => {
      var xhr = new XMLHttpRequest();
      var done = false;
      var finish = (ok: boolean) => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        resolve(ok);
      };
      var timer = window.setTimeout(() => {
        try {
          xhr.abort();
        } catch (_e) {
          // ignore
        }
        finish(false);
      }, limit);

      xhr.onreadystatechange = () => {
        if (done) return;
        if (xhr.readyState >= 2) {
          if (xhr.status >= 200 && xhr.status < 400) {
            try {
              xhr.abort();
            } catch (_e) {
              // ignore
            }
            finish(true);
          } else if (xhr.readyState === 4) {
            finish(false);
          }
        }
      };

      try {
        xhr.open('GET', streamUrl, true);
        xhr.setRequestHeader('Range', 'bytes=0-1024');
        xhr.send();
      } catch (_e) {
        finish(false);
      }
    });
  });
}
