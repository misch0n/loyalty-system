/**
 * Camera scanning wrapper (html5-qrcode).
 *
 * Thin, framework-free wrapper so UI components don't depend on the scanner lib
 * directly. Camera access needs a secure context (HTTPS, or `localhost`).
 *
 * **Between scans the camera is paused, not stopped** (register S5,
 * SCOPE-DECISIONS §4.1). `stop()` releases the device, and opening it again is
 * what can make a browser ask for camera permission again — after every read,
 * as this wrapper's only caller used to. `pause()` keeps the device and only
 * stops reading codes (freezing the preview), so `resume()` cannot prompt.
 * `stop()` is for leaving the scan screen: the camera's light goes out.
 */

import { Html5Qrcode, Html5QrcodeScannerState } from 'html5-qrcode';

export interface ScannerHandle {
  /** Stop reading codes and freeze the preview. The camera stays open. No-op unless reading. */
  pause: () => void;
  /** Read codes again after `pause()`. No-op unless paused. */
  resume: () => void;
  /** Release the camera. Safe to call more than once. */
  stop: () => Promise<void>;
}

/**
 * Start scanning into the element with the given id. Calls `onResult` with the
 * decoded text on each successful read. Resolves once the camera is open, which
 * is after the browser's permission prompt if it shows one.
 */
export async function startScanner(
  elementId: string,
  onResult: (text: string) => void,
  onError?: (message: string) => void,
): Promise<ScannerHandle> {
  const scanner = new Html5Qrcode(elementId);
  await scanner.start(
    { facingMode: 'environment' },
    { fps: 10, qrbox: { width: 220, height: 220 } },
    (decodedText) => onResult(decodedText),
    (errorMessage) => onError?.(errorMessage),
  );
  // html5-qrcode throws from `pause()`/`resume()` in the wrong state — and
  // from `pause()` even in the right one until the video has shown its first
  // frame, because only then does it build its "paused" overlay. Its state has
  // already changed by the time it throws, so reading has stopped either way.
  // Nothing here may throw into React: the app has no error boundary.
  return {
    pause: () => {
      if (scanner.getState() !== Html5QrcodeScannerState.SCANNING) return;
      try {
        scanner.pause(true);
      } catch {
        // Not showing yet — see above.
      }
    },
    resume: () => {
      if (scanner.getState() !== Html5QrcodeScannerState.PAUSED) return;
      try {
        scanner.resume();
      } catch {
        // Closed underneath us; the next open replaces it.
      }
    },
    stop: async () => {
      try {
        await scanner.stop();
        scanner.clear();
      } catch {
        // Already stopped — ignore.
      }
    },
  };
}
