import { useEffect, useState } from 'react';

/** Seconds left before another code may be requested; `start` restarts the wait. */
export function useCooldown(seconds: number): [number, () => void] {
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (until <= Date.now()) return undefined;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= until) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [until]);

  const left = Math.max(0, Math.ceil((until - now) / 1000));
  const start = () => {
    const current = Date.now();
    setNow(current);
    setUntil(current + seconds * 1000);
  };
  return [left, start];
}

export const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const errorText = (err: unknown) => (err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.');

/** Respect reduced motion, and skip the pause where the platform cannot tell (tests, old browsers). */
export const motionAllowed = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
