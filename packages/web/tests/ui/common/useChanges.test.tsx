import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ServicesProvider } from '../../../src/ui/common/ServicesContext';
import { useChanges } from '../../../src/ui/common/useChanges';
import type { Services } from '../../../src/services/Services';
import type { ChangeSignal } from '../../../src/services/changes';
import { fakeChanges, type FakeChanges } from '../../helpers/fakeChanges';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let changes: FakeChanges;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  changes = fakeChanges();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function Probe({ subject, onSignal }: { subject: string | null; onSignal: (s: ChangeSignal) => void }) {
  useChanges(subject, onSignal);
  return null;
}

function render(subject: string | null, onSignal: (s: ChangeSignal) => void) {
  act(() => {
    root.render(
      <ServicesProvider value={{ changes } as unknown as Services}>
        <Probe subject={subject} onSignal={onSignal} />
      </ServicesProvider>,
    );
  });
}

describe('useChanges', () => {
  it('opens nothing without a subject — a stream needs a session the screen knows about', () => {
    render(null, vi.fn());
    expect(changes.open).not.toHaveBeenCalled();
  });

  it('opens one stream for a subject and hands it every signal', () => {
    const onSignal = vi.fn();
    render('c1', onSignal);
    expect(changes.openCount).toBe(1);
    changes.resync();
    changes.change('commit');
    expect(onSignal.mock.calls.map(([s]) => s.type)).toEqual(['resync', 'change']);
  });

  it('uses the latest handler without reopening the stream', () => {
    const first = vi.fn();
    const second = vi.fn();
    render('c1', first);
    render('c1', second);
    changes.resync();
    expect(changes.open).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('reopens for a different subject, and closes when there is none', () => {
    render('c1', vi.fn());
    render('c2', vi.fn());
    expect(changes.open).toHaveBeenCalledTimes(2);
    expect(changes.openCount).toBe(1);
    render(null, vi.fn());
    expect(changes.openCount).toBe(0);
  });

  it('closes on unmount', () => {
    render('c1', vi.fn());
    act(() => root.unmount());
    expect(changes.openCount).toBe(0);
    root = createRoot(container);
  });
});
