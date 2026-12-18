import React from 'react';
import { Field } from './fields';

interface Props {
  label: string;
  value: string;
  onChange: (value: string) => void;
  aux?: React.ReactNode;
}

/** One box for the 6 digit code so paste and one-time-code autofill keep working. */
export const CodeInput: React.FC<Props> = ({ label, value, onChange, aux }) => (
  <Field label={label} aux={aux}>
    {(field) => (
      <input
        {...field}
        className="ax-input ax-input--code"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        maxLength={6}
        autoFocus
        required
      />
    )}
  </Field>
);
