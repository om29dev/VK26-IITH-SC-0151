import React, { useCallback, useEffect, useState } from 'react';
import { LoaderCircle, RotateCw } from 'lucide-react';
import { loadSession } from '../../api/auth';
import { useSession } from '../../state/session';
import { AuthShell } from './AuthShell';
import { AuthAlert, AuthScreen } from './AuthScreen';

/** Keeps the dashboard closed until the backend says someone is signed in. */
export const AuthGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { mode, user } = useSession();
  const [failed, setFailed] = useState(false);
  const [checking, setChecking] = useState(true);

  const settle = useCallback(
    () =>
      loadSession()
        .then(
          () => setFailed(false),
          () => setFailed(true)
        )
        .finally(() => setChecking(false)),
    []
  );

  useEffect(() => {
    void settle();
  }, [settle]);

  const retry = () => {
    setChecking(true);
    void settle();
  };

  if (user) return <>{children}</>;
  if (mode === 'cognito') return <AuthScreen />;

  const blocked = failed || mode;

  return (
    <AuthShell scene="idle">
      {blocked ? (
        <div className="ax-step">
          <h1 className="ax-title">{failed ? 'No connection' : 'Sign in elsewhere'}</h1>
          <AuthAlert>{failed ? 'The server cannot be reached.' : 'Sign in through your organisation, then try again.'}</AuthAlert>
          <button type="button" className="ax-submit" onClick={retry} disabled={checking}>
            <span className="ax-submit__label">{checking ? 'Checking' : 'Try again'}</span>
            {checking ? <LoaderCircle size={17} className="ax-spin" aria-hidden="true" /> : <RotateCw size={16} aria-hidden="true" />}
          </button>
        </div>
      ) : (
        <p className="ax-checking" role="status">
          <LoaderCircle size={16} className="ax-spin" aria-hidden="true" />
          Checking sign-in
        </p>
      )}
    </AuthShell>
  );
};
