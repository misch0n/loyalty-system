/**
 * The scanner is a thin wrapper over html5-qrcode. We mock the library so we can
 * assert the wrapper wires the camera config and callbacks correctly, that the
 * returned handle pauses and resumes without letting the camera go (register
 * S5), and that it stops + clears the camera (swallowing teardown errors).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  clear: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  getState: vi.fn(),
  ctor: vi.fn(),
}));

// The library's own state numbers (`Html5QrcodeScannerState`).
const SCANNING = 2;
const PAUSED = 3;

vi.mock('html5-qrcode', () => ({
  Html5QrcodeScannerState: { UNKNOWN: 0, NOT_STARTED: 1, SCANNING: 2, PAUSED: 3 },
  Html5Qrcode: class {
    constructor(elementId: string) {
      mocks.ctor(elementId);
    }
    start = mocks.start;
    stop = mocks.stop;
    clear = mocks.clear;
    pause = mocks.pause;
    resume = mocks.resume;
    getState = mocks.getState;
  },
}));

import { startScanner } from '../../src/qr/scan';

type SuccessCb = (text: string) => void;
type ErrorCb = (message: string) => void;
let capturedSuccess: SuccessCb;
let capturedError: ErrorCb;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.start.mockImplementation(
    (_camera: unknown, _config: unknown, onSuccess: SuccessCb, onError: ErrorCb) => {
      capturedSuccess = onSuccess;
      capturedError = onError;
      return Promise.resolve();
    },
  );
  mocks.stop.mockResolvedValue(undefined);
});

describe('startScanner', () => {
  it('starts the rear camera with the expected scan box and target element', async () => {
    await startScanner('reader', () => {});
    expect(mocks.ctor).toHaveBeenCalledWith('reader');
    expect(mocks.start).toHaveBeenCalledWith(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 220, height: 220 } },
      expect.any(Function),
      expect.any(Function),
    );
  });

  it('forwards decoded results and errors to the supplied callbacks', async () => {
    const onResult = vi.fn();
    const onError = vi.fn();
    await startScanner('reader', onResult, onError);
    capturedSuccess('TOKEN-123');
    capturedError('not found');
    expect(onResult).toHaveBeenCalledWith('TOKEN-123');
    expect(onError).toHaveBeenCalledWith('not found');
  });

  it('pause() stops reading and freezes the preview, but keeps the camera', async () => {
    const handle = await startScanner('reader', () => {});
    mocks.getState.mockReturnValue(SCANNING);
    handle.pause();
    expect(mocks.pause).toHaveBeenCalledWith(true);
    expect(mocks.stop).not.toHaveBeenCalled();
  });

  it('resume() reads again after a pause', async () => {
    const handle = await startScanner('reader', () => {});
    mocks.getState.mockReturnValue(PAUSED);
    handle.resume();
    expect(mocks.resume).toHaveBeenCalledTimes(1);
  });

  it('pause() and resume() are no-ops in the wrong state (the library would throw)', async () => {
    const handle = await startScanner('reader', () => {});
    mocks.getState.mockReturnValue(PAUSED);
    handle.pause();
    mocks.getState.mockReturnValue(SCANNING);
    handle.resume();
    expect(mocks.pause).not.toHaveBeenCalled();
    expect(mocks.resume).not.toHaveBeenCalled();
  });

  it('pause() swallows the library’s throw before the first frame (no paused overlay yet)', async () => {
    const handle = await startScanner('reader', () => {});
    mocks.getState.mockReturnValue(SCANNING);
    mocks.pause.mockImplementationOnce(() => {
      throw '[internal error] scanner paused UI element not found';
    });
    expect(() => handle.pause()).not.toThrow();
  });

  it('resume() swallows a library throw too', async () => {
    const handle = await startScanner('reader', () => {});
    mocks.getState.mockReturnValue(PAUSED);
    mocks.resume.mockImplementationOnce(() => {
      throw "renderedCamera doesn't exist while trying resume()";
    });
    expect(() => handle.resume()).not.toThrow();
  });

  it('stop() stops and clears the camera', async () => {
    const handle = await startScanner('reader', () => {});
    await handle.stop();
    expect(mocks.stop).toHaveBeenCalledTimes(1);
    expect(mocks.clear).toHaveBeenCalledTimes(1);
  });

  it('stop() swallows teardown errors (camera already stopped)', async () => {
    mocks.stop.mockRejectedValueOnce(new Error('already stopped'));
    const handle = await startScanner('reader', () => {});
    await expect(handle.stop()).resolves.toBeUndefined();
  });
});
