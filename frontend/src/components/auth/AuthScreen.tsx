import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft } from 'lucide-react';
import { enterSession, forgotPassword, login, resetPassword } from '../../api/auth';
import { ApiError } from '../../api/client';
import type { SessionUser } from '../../state/session';
import { AuthShell, type AuthScene } from './AuthShell';
import { CodeInput } from './CodeInput';
import { EMAIL_PATTERN, errorText, motionAllowed, useCooldown } from './authUtils';
import { Field, PasswordInput, StrengthMeter, SubmitButton, type SubmitPhase } from './fields';
import { MIN_PASSWORD } from './passwordStrength';
import { RegisterForm } from './RegisterForm';

type Step = 'signin' | 'register' | 'forgot' | 'reset';

const ORDER: Record<Step, number> = { signin: 0, register: 1, forgot: 1, reset: 2 };

const TITLE: Record<Step, string> = {
  signin: 'Sign in',
  register: 'Create account',
  forgot: 'Forgot password',
  reset: 'Set a new password'
};

const SCENE: Record<Step, AuthScene> = { signin: 'signin', register: 'register', forgot: 'recover', reset: 'recover' };

/** Long enough to see the network lock on, short enough not to feel like a wait. */
const GRANTED_PAUSE_MS = 720;
const RESEND_WAIT_SEC = 30;

export const AuthAlert: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="ax-alert" role="alert">
    <AlertTriangle size={16} aria-hidden="true" />
    <p>{children}</p>
  </div>
);

export const AuthScreen: React.FC = () => {
  const [step, setStep] = useState<Step>('signin');
  const [direction, setDirection] = useState<'forward' | 'back'>('forward');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<SubmitPhase>('idle');
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [unconfirmed, setUnconfirmed] = useState<{ email: string; password: string }>();
  const [resendIn, startResendWait] = useCooldown(RESEND_WAIT_SEC);
  const [notice, setNotice] = useState('');
  const enterTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(enterTimer.current), []);

  const go = (next: Step) => {
    setDirection(ORDER[next] >= ORDER[step] ? 'forward' : 'back');
    setStep(next);
    setCode('');
    setError(null);
    setNotice('');
    setPassword('');
    setTouched({});
    setUnconfirmed(undefined);
  };

  /** Shows the hand-off on the drawing, then opens the dashboard. */
  const signedIn = (user: SessionUser) => {
    setPhase('done');
    setError(null);
    if (!motionAllowed()) return enterSession(user);
    enterTimer.current = window.setTimeout(() => enterSession(user), GRANTED_PAUSE_MS);
  };

  const emailProblem = !email.trim()
    ? 'Enter your email address.'
    : !EMAIL_PATTERN.test(email.trim())
      ? 'That does not look like an email address.'
      : null;
  const passwordProblem =
    step === 'reset'
      ? password.length < MIN_PASSWORD
        ? `Use at least ${MIN_PASSWORD} characters.`
        : null
      : !password
        ? 'Enter your password.'
        : null;
  const codeProblem = code.length === 6 ? null : 'Enter the 6 digit code from the email.';

  const problems: Record<string, string | null> = {
    email: step === 'reset' ? null : emailProblem,
    password: step === 'forgot' ? null : passwordProblem,
    code: step === 'reset' ? codeProblem : null
  };
  const shown = (name: string) => (touched[name] ? problems[name] : null);
  const touch = (name: string) => () => setTouched((seen) => ({ ...seen, [name]: true }));

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const invalid = Object.keys(problems).filter((name) => problems[name]);
    if (invalid.length) {
      setTouched({ email: true, password: true, code: true });
      event.currentTarget.querySelector<HTMLInputElement>('[aria-invalid="true"], input:invalid')?.focus();
      return;
    }

    setPhase('busy');
    setError(null);
    setNotice('');
    try {
      if (step === 'signin') signedIn(await login(email.trim(), password, remember));
      else if (step === 'forgot') {
        await forgotPassword(email.trim());
        startResendWait();
        go('reset');
        setPhase('idle');
      } else signedIn(await resetPassword(email.trim(), code, password));
    } catch (err) {
      setPhase('idle');
      if (step === 'signin' && err instanceof ApiError && err.status === 409) {
        setUnconfirmed({ email: email.trim(), password });
        setDirection('forward');
        setStep('register');
      }
      setError(errorText(err));
    }
  };

  const resend = async () => {
    setError(null);
    setNotice('');
    try {
      await forgotPassword(email.trim());
      startResendWait();
      setNotice('A new code is on its way.');
    } catch (err) {
      setError(errorText(err));
    }
  };

  const tabbed = step === 'signin' || step === 'register';
  const scene: AuthScene = phase === 'done' ? 'granted' : SCENE[step];

  const onTabKey = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next = step === 'signin' ? 'register' : 'signin';
    go(next);
    document.getElementById(`ax-tab-${next}`)?.focus();
  };

  const intro: Record<Step, React.ReactNode> = {
    signin: 'Welcome back. Pick up the live picture where you left it.',
    register: unconfirmed ? 'Your account is waiting on one last check.' : 'Two short steps, then confirm your email.',
    forgot: 'Enter the email on your account and we will send a 6 digit code.',
    reset: (
      <>
        If <strong>{email.trim()}</strong> has an account, a 6 digit code is on its way.
      </>
    )
  };

  return (
    <AuthShell scene={scene}>
      {tabbed ? (
        <div className="ax-tabs" role="tablist" aria-label="Account access" data-active={step}>
          {(['signin', 'register'] as const).map((tab) => (
            <button
              key={tab}
              id={`ax-tab-${tab}`}
              type="button"
              role="tab"
              className="ax-tabs__tab"
              aria-selected={step === tab}
              aria-controls="ax-auth-panel"
              tabIndex={step === tab ? 0 : -1}
              onClick={() => step !== tab && go(tab)}
              onKeyDown={onTabKey}
            >
              {TITLE[tab]}
            </button>
          ))}
          <span className="ax-tabs__ink" aria-hidden="true" />
        </div>
      ) : (
        <button type="button" className="ax-back" onClick={() => go('signin')}>
          <ArrowLeft size={15} aria-hidden="true" />
          Back to sign in
        </button>
      )}

      <div
        key={step}
        id="ax-auth-panel"
        className="ax-step"
        data-direction={direction}
        role={tabbed ? 'tabpanel' : undefined}
        aria-labelledby={tabbed ? `ax-tab-${step}` : undefined}
      >
        <h1 className="ax-title">{TITLE[step]}</h1>
        <p className="ax-intro">{intro[step]}</p>

        {error && <AuthAlert>{error}</AuthAlert>}

        {step === 'register' ? (
          <RegisterForm unconfirmed={unconfirmed} onError={setError} onSignedIn={signedIn} />
        ) : (
          <form className="ax-form" onSubmit={submit} noValidate>
            {step === 'reset' ? (
              <CodeInput
                label="Code"
                value={code}
                onChange={setCode}
                aux={
                  <button type="button" className="ax-link" disabled={resendIn > 0} onClick={() => void resend()}>
                    {resendIn > 0 ? `Send a new code in ${resendIn}s` : 'Send a new code'}
                  </button>
                }
              />
            ) : (
              <Field label="Email" error={shown('email')}>
                {(field) => (
                  <input
                    {...field}
                    className="ax-input"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    onBlur={touch('email')}
                    autoComplete={step === 'signin' ? 'username' : 'email'}
                    inputMode="email"
                    placeholder="name@organisation.org"
                    autoFocus
                    required
                  />
                )}
              </Field>
            )}

            {step !== 'forgot' && (
              <Field
                label={step === 'reset' ? 'New password' : 'Password'}
                error={shown('password')}
                aux={
                  step === 'signin' && (
                    <button type="button" className="ax-link" onClick={() => go('forgot')}>
                      Forgot password?
                    </button>
                  )
                }
              >
                {(field) => (
                  <PasswordInput
                    field={field}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onBlur={touch('password')}
                    autoComplete={step === 'reset' ? 'new-password' : 'current-password'}
                    maxLength={128}
                    required
                  />
                )}
              </Field>
            )}

            {step === 'reset' && <StrengthMeter password={password} context={[email]} />}

            {step === 'signin' && (
              <label className="ax-check">
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                <span className="ax-check__box" aria-hidden="true" />
                <span>
                  Remember me
                  <span className="ax-check__note">Stay signed in on this device for 7 days</span>
                </span>
              </label>
            )}

            <SubmitButton
              phase={phase}
              busyLabel={step === 'forgot' ? 'Sending code' : step === 'reset' ? 'Saving password' : 'Signing in'}
            >
              {step === 'signin' ? 'Sign in' : step === 'forgot' ? 'Send code' : 'Save password and sign in'}
            </SubmitButton>

            {notice && (
              <p className="ax-notice" role="status">
                {notice}
              </p>
            )}
          </form>
        )}

        {step === 'signin' && (
          <p className="ax-switch">
            New to NIRIKSHA?{' '}
            <button type="button" className="ax-link" onClick={() => go('register')}>
              Create an account
            </button>
          </p>
        )}
        {step === 'register' && !unconfirmed && (
          <p className="ax-switch">
            Already have an account?{' '}
            <button type="button" className="ax-link" onClick={() => go('signin')}>
              Sign in instead
            </button>
          </p>
        )}
      </div>
    </AuthShell>
  );
};
