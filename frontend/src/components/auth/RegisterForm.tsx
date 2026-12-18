import React, { useState } from 'react';
import clsx from 'clsx';
import { ArrowLeft, Check } from 'lucide-react';
import { confirmRegistration, register } from '../../api/auth';
import type { SessionUser } from '../../state/session';
import { CodeInput } from './CodeInput';
import { EMAIL_PATTERN, errorText } from './authUtils';
import { Field, PasswordInput, StrengthMeter, SubmitButton, type SubmitPhase } from './fields';
import { MIN_PASSWORD } from './passwordStrength';

interface Props {
  /** Set when sign-in found an account whose email is not confirmed yet */
  unconfirmed?: { email: string; password: string };
  onError: (message: string | null) => void;
  onSignedIn: (user: SessionUser) => void;
}

type Stage = 'account' | 'contact' | 'email';

const STAGES: { id: Stage; label: string }[] = [
  { id: 'account', label: 'Account' },
  { id: 'contact', label: 'Contact' },
  { id: 'email', label: 'Verify email' }
];

const today = () => new Date().toISOString().slice(0, 10);

const Stepper: React.FC<{ stage: Stage }> = ({ stage }) => {
  const current = STAGES.findIndex((item) => item.id === stage);
  return (
    <ol className="ax-stepper" aria-label={`Step ${current + 1} of ${STAGES.length}: ${STAGES[current].label}`}>
      {STAGES.map((item, index) => (
        <li
          key={item.id}
          className={clsx('ax-stepper__item', index < current && 'is-done', index === current && 'is-current')}
          aria-current={index === current ? 'step' : undefined}
        >
          <span className="ax-stepper__mark" aria-hidden="true">
            {index < current ? <Check size={11} strokeWidth={3} /> : String(index + 1).padStart(2, '0')}
          </span>
          <span className="ax-stepper__label">{item.label}</span>
        </li>
      ))}
    </ol>
  );
};

/** Account details, contact details, then the emailed code. */
export const RegisterForm: React.FC<Props> = ({ unconfirmed, onError, onSignedIn }) => {
  const [stage, setStage] = useState<Stage>(unconfirmed ? 'email' : 'account');
  const [direction, setDirection] = useState<'forward' | 'back'>('forward');
  const [name, setName] = useState('');
  const [email, setEmail] = useState(unconfirmed?.email ?? '');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState(unconfirmed?.password ?? '');
  const [confirm, setConfirm] = useState('');
  const [birthdate, setBirthdate] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [code, setCode] = useState('');
  const [phase, setPhase] = useState<SubmitPhase>('idle');
  const [touched, setTouched] = useState<Record<string, boolean>>({});

  const move = (next: Stage, dir: 'forward' | 'back' = 'forward') => {
    setDirection(dir);
    setStage(next);
    setTouched({});
  };

  const run = async (action: () => Promise<void>) => {
    setPhase('busy');
    onError(null);
    try {
      await action();
      setPhase((now) => (now === 'busy' ? 'idle' : now));
    } catch (err) {
      setPhase('idle');
      onError(errorText(err));
    }
  };

  const finish = (signedIn: SessionUser) => {
    setPhase('done');
    onSignedIn(signedIn);
  };

  const phoneDigits = phone.replace(/\D/g, '');
  const problems: Record<string, string | null> =
    stage === 'account'
      ? {
          name: name.trim() ? null : 'Enter your full name.',
          email: !email.trim()
            ? 'Enter your email address.'
            : EMAIL_PATTERN.test(email.trim())
              ? null
              : 'That does not look like an email address.',
          password: password.length >= MIN_PASSWORD ? null : `Use at least ${MIN_PASSWORD} characters.`,
          confirm: !confirm ? 'Enter the password again.' : confirm === password ? null : 'The passwords do not match.'
        }
      : stage === 'contact'
        ? {
            phone: phoneDigits.length >= 7 && /^\+?[\d\s()-]+$/.test(phone.trim()) ? null : 'Enter a mobile number, with its country code if it is not local.',
            birthdate: birthdate && birthdate >= '1900-01-01' && birthdate < today() ? null : 'Enter your date of birth.',
            agreed: agreed ? null : 'Confirm that you are authorised to use this network.'
          }
        : { code: code.length === 6 ? null : 'Enter the 6 digit code.' };

  const shown = (key: string) => (touched[key] ? problems[key] : null);
  const touch = (key: string) => () => setTouched((seen) => ({ ...seen, [key]: true }));

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (Object.values(problems).some(Boolean)) {
      setTouched(Object.fromEntries(Object.keys(problems).map((key) => [key, true])));
      const form = event.currentTarget;
      // Wait a frame so the fields that just turned invalid carry the attribute
      window.requestAnimationFrame(() => form.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus());
      return;
    }

    if (stage === 'account') return move('contact');
    if (stage === 'contact') {
      void run(async () => {
        await register({ name: name.trim(), email: email.trim(), phone: phone.trim(), birthdate, password, confirm_password: confirm });
        setCode('');
        move('email');
      });
    } else {
      void run(async () => {
        const done = await confirmRegistration(email.trim(), password, code);
        finish(done.user);
      });
    }
  };

  const verifying = stage === 'email';

  return (
    <>
      <Stepper stage={stage} />
      <form key={stage} className="ax-form ax-step" data-direction={direction} onSubmit={submit} noValidate>
        {stage === 'account' && (
          <>
            <Field label="Full name" error={shown('name')}>
              {(field) => (
                <input
                  {...field}
                  className="ax-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={touch('name')}
                  autoComplete="name"
                  maxLength={80}
                  autoFocus
                  required
                />
              )}
            </Field>
            <Field label="Email" error={shown('email')}>
              {(field) => (
                <input
                  {...field}
                  className="ax-input"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onBlur={touch('email')}
                  autoComplete="email"
                  inputMode="email"
                  placeholder="name@organisation.org"
                  required
                />
              )}
            </Field>
            <Field label="Password" error={shown('password')}>
              {(field) => (
                <PasswordInput
                  field={field}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onBlur={touch('password')}
                  autoComplete="new-password"
                  maxLength={128}
                  required
                />
              )}
            </Field>
            <StrengthMeter password={password} context={[name, email]} />
            <Field
              label="Confirm password"
              error={shown('confirm')}
              aux={
                confirm.length > 0 &&
                confirm === password && (
                  <span className="ax-match">
                    <Check size={13} strokeWidth={3} aria-hidden="true" /> Matches
                  </span>
                )
              }
            >
              {(field) => (
                <PasswordInput
                  field={field}
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  onBlur={touch('confirm')}
                  autoComplete="new-password"
                  maxLength={128}
                  required
                />
              )}
            </Field>
            <SubmitButton phase={phase} busyLabel="Checking">
              Continue
            </SubmitButton>
          </>
        )}

        {stage === 'contact' && (
          <>
            <Field
              label="Mobile number"
              error={shown('phone')}
              hint="Hazard call-outs ring this number. We will confirm it by text."
            >
              {(field) => (
                <input
                  {...field}
                  className="ax-input"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  onBlur={touch('phone')}
                  autoComplete="tel"
                  inputMode="tel"
                  maxLength={32}
                  autoFocus
                  required
                />
              )}
            </Field>
            <Field label="Birthdate" error={shown('birthdate')}>
              {(field) => (
                <input
                  {...field}
                  className="ax-input"
                  type="date"
                  value={birthdate}
                  onChange={(e) => setBirthdate(e.target.value)}
                  onBlur={touch('birthdate')}
                  autoComplete="bday"
                  min="1900-01-01"
                  max={today()}
                  required
                />
              )}
            </Field>
            <div className={clsx('ax-field', shown('agreed') && 'ax-field--invalid')}>
              <label className="ax-check">
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(e) => {
                    setAgreed(e.target.checked);
                    touch('agreed')();
                  }}
                  aria-invalid={shown('agreed') ? true : undefined}
                  aria-describedby={shown('agreed') ? 'ax-agree-error' : undefined}
                  required
                />
                <span className="ax-check__box" aria-hidden="true" />
                <span>I am authorised to monitor and act on this network, and will use it only for that work.</span>
              </label>
              {shown('agreed') && (
                <p id="ax-agree-error" className="ax-field__error">
                  {shown('agreed')}
                </p>
              )}
            </div>
            <div className="ax-actions">
              <button type="button" className="ax-ghost" onClick={() => move('account', 'back')} disabled={phase !== 'idle'}>
                <ArrowLeft size={15} aria-hidden="true" />
                Back
              </button>
              <SubmitButton phase={phase} busyLabel="Creating account">
                Create account
              </SubmitButton>
            </div>
          </>
        )}

        {verifying && (
          <>
            <p className="ax-sent">
              If <strong>{email.trim()}</strong> can receive one, a 6 digit code is on its way.
            </p>
            <CodeInput label="Email code" value={code} onChange={setCode} />
            <SubmitButton
              phase={phase}
              disabled={code.length !== 6}
              busyLabel="Checking code"
              doneLabel="Account ready"
            >
              Confirm email
            </SubmitButton>
          </>
        )}
      </form>
    </>
  );
};
