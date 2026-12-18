import { describe, expect, it } from 'vitest';
import { scorePassword } from '../components/auth/passwordStrength';

describe('password strength', () => {
  it('counts down to the 8 characters the server requires', () => {
    expect(scorePassword('')).toMatchObject({ level: 0, label: 'Too short' });
    expect(scorePassword('abcdefg').hint).toBe('1 more character to go.');
  });

  it('rewards length over symbols', () => {
    expect(scorePassword('river lamp quiet orbit').level).toBe(4);
    expect(scorePassword('Tq7!vbnr').level).toBe(2);
    expect(scorePassword('Tq7!vbnr').level).toBeLessThan(scorePassword('river lamp quiet orbit').level);
  });

  it('marks down guessable patterns', () => {
    expect(scorePassword('Password2024!').label).toBe('Weak');
    expect(scorePassword('aaaaaaaaaaaaaaaa').label).toBe('Weak');
    expect(scorePassword('xk12345678zq').level).toBeLessThanOrEqual(2);
  });

  it('marks down the person\'s own name and email', () => {
    const strength = scorePassword('ashakumar-2030!', ['Asha Kumar', 'asha@example.test']);
    expect(strength.label).toBe('Weak');
    expect(strength.hint).toBe('Leave your name and email out of it.');
  });
});
