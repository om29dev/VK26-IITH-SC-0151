import React, { useId, useState } from 'react';
import clsx from 'clsx';
import { ArrowRight, Check, Eye, EyeOff, LoaderCircle } from 'lucide-react';
import { scorePassword } from './passwordStrength';

/** Props a field hands to its input so the label, hint and error stay linked. */
export interface FieldInputProps {
  id: string;
  'aria-invalid': boolean | undefined;
  'aria-describedby': string | undefined;
}

interface FieldProps {
  label: string;
  /** Sits on the label row, right-aligned: a "Forgot password?" link, a counter */
  aux?: React.ReactNode;
  hint?: React.ReactNode;
  error?: string | null;
  children: (input: FieldInputProps) => React.ReactNode;
}

export const Field: React.FC<FieldProps> = ({ label, aux, hint, error, children }) => {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={clsx('ax-field', error && 'ax-field--invalid')}>
      <div className="ax-field__row">
        <label htmlFor={id} className="ax-field__label">
          {label}
        </label>
        {aux}
      </div>
      {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy })}
      {error && (
        <p id={errorId} className="ax-field__error">
          {error}
        </p>
      )}
      {hint && !error && (
        <p id={hintId} className="ax-field__hint">
          {hint}
        </p>
      )}
    </div>
  );
};

type InputProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>;

interface PasswordInputProps extends InputProps {
  field: FieldInputProps;
}

/** A password box with a show/hide toggle and a Caps Lock warning. */
export const PasswordInput: React.FC<PasswordInputProps> = ({ field, className, onKeyUp, onBlur, ...rest }) => {
  const [visible, setVisible] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const capsId = `${field.id}-caps`;

  const track = (event: React.KeyboardEvent<HTMLInputElement>) => {
    // Some platforms report nothing for synthetic or IME keys; keep the last known state
    if (typeof event.getModifierState === 'function') setCapsLock(event.getModifierState('CapsLock'));
    onKeyUp?.(event);
  };

  const describedBy = [field['aria-describedby'], capsLock ? capsId : null].filter(Boolean).join(' ') || undefined;

  return (
    <>
      <div className="ax-input-wrap">
        <input
          {...rest}
          {...field}
          aria-describedby={describedBy}
          type={visible ? 'text' : 'password'}
          className={clsx('ax-input ax-input--trailing', className)}
          onKeyUp={track}
          onBlur={(event) => {
            setCapsLock(false);
            onBlur?.(event);
          }}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
        />
        <button
          type="button"
          className="ax-reveal"
          aria-label="Show password"
          aria-pressed={visible}
          aria-controls={field.id}
          onClick={() => setVisible((shown) => !shown)}
        >
          {visible ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
        </button>
      </div>
      {capsLock && (
        <p id={capsId} className="ax-field__caps">
          Caps Lock is on
        </p>
      )}
    </>
  );
};

/** Four segments that fill as the password improves. Updates are announced politely. */
export const StrengthMeter: React.FC<{ password: string; context?: string[] }> = ({ password, context }) => {
  const { level, label, hint } = scorePassword(password, context);
  const empty = password.length === 0;

  return (
    <div className="ax-strength" data-level={empty ? 'none' : level}>
      <div className="ax-strength__bars" aria-hidden="true">
        {[1, 2, 3, 4].map((segment) => (
          <span key={segment} className={clsx('ax-strength__bar', !empty && segment <= Math.max(level, 1) && 'is-on')} />
        ))}
      </div>
      <p className="ax-strength__text" aria-live="polite">
        {empty ? (
          'Use at least 8 characters. A short phrase is easy to remember.'
        ) : (
          <>
            <span className="ax-strength__label">{label}</span>
            <span className="ax-strength__hint">{hint}</span>
          </>
        )}
      </p>
    </div>
  );
};

export type SubmitPhase = 'idle' | 'busy' | 'done';

interface SubmitProps {
  phase: SubmitPhase;
  children: string;
  busyLabel: string;
  doneLabel?: string;
  disabled?: boolean;
}

/** The primary action. A thin bar runs along its base while a request is out. */
export const SubmitButton: React.FC<SubmitProps> = ({ phase, children, busyLabel, doneLabel = 'Signed in', disabled }) => (
  <button
    type="submit"
    className={clsx('ax-submit', phase !== 'idle' && `ax-submit--${phase}`)}
    disabled={disabled || phase !== 'idle'}
    aria-busy={phase === 'busy' || undefined}
  >
    <span className="ax-submit__label">
      {phase === 'busy' ? busyLabel : phase === 'done' ? doneLabel : children}
    </span>
    {phase === 'busy' ? (
      <LoaderCircle size={17} className="ax-spin" aria-hidden="true" />
    ) : phase === 'done' ? (
      <Check size={17} aria-hidden="true" />
    ) : (
      <ArrowRight size={17} className="ax-submit__arrow" aria-hidden="true" />
    )}
  </button>
);
