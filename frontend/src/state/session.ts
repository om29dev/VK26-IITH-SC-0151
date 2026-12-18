/** Who is signed in. One value shared by the gate, the header and alert actions. */
import { useSyncExternalStore } from 'react';

export interface SessionUser {
  name: string;
  email: string;
}

export interface Session {
  /** 'off' and 'alb' have no sign-in screen of ours */
  mode: 'off' | 'alb' | 'cognito' | null;
  user: SessionUser | null;
}

let session: Session = { mode: null, user: null };
const listeners = new Set<() => void>();

export function setSession(next: Session) {
  session = next;
  listeners.forEach((notify) => notify());
}

export const getSession = () => session;

const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
};

export const useSession = () => useSyncExternalStore(subscribe, getSession);

export const operatorName = () => session.user?.name || 'Operator';

export const initials = (name: string) => name.split(/\s+/).map((word) => word[0]).join('').slice(0, 2).toUpperCase();
