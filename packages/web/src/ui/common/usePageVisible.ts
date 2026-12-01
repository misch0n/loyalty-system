import { useEffect, useState } from 'react';

/**
 * Whether the page is on screen — false while the tab is in the background,
 * the app is switched away from, or the device is locked. Anything other than
 * `hidden` counts as visible.
 */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState !== 'hidden');
    onChange();
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return visible;
}
