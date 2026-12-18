/**
 * Advisory password scoring for the sign-up and reset forms. The server only
 * insists on 8 characters, so this never blocks a submit: it rewards length
 * first and marks down the patterns people actually guess.
 */

export const MIN_PASSWORD = 8;

export type StrengthLevel = 0 | 1 | 2 | 3 | 4;

export interface Strength {
  level: StrengthLevel;
  label: 'Too short' | 'Weak' | 'Fair' | 'Good' | 'Strong';
  hint: string;
}

const LABELS: Strength['label'][] = ['Too short', 'Weak', 'Fair', 'Good', 'Strong'];

const COMMON = [
  'password', 'passw0rd', 'qwerty', 'letmein', 'welcome', 'iloveyou', 'admin', 'monkey',
  'dragon', 'football', 'baseball', 'sunshine', 'princess', 'master', 'login', 'abc123',
  'niriksha'
];

const SEQUENCES = ['0123456789', 'abcdefghijklmnopqrstuvwxyz', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

function hasSequence(value: string): boolean {
  const lower = value.toLowerCase();
  return SEQUENCES.some((run) => {
    for (let i = 0; i + 4 <= run.length; i++) {
      const chunk = run.slice(i, i + 4);
      if (lower.includes(chunk) || lower.includes([...chunk].reverse().join(''))) return true;
    }
    return false;
  });
}

/** Parts of the person's own name or email that should not appear in the password. */
function personalWords(context: string[]): string[] {
  return context
    .flatMap((item) => item.toLowerCase().split(/[^a-z0-9]+/))
    .filter((word) => word.length >= 3);
}

export function scorePassword(password: string, context: string[] = []): Strength {
  if (password.length < MIN_PASSWORD) {
    const left = MIN_PASSWORD - password.length;
    return {
      level: 0,
      label: LABELS[0],
      hint: password ? `${left} more character${left === 1 ? '' : 's'} to go.` : `Use at least ${MIN_PASSWORD} characters.`
    };
  }

  const lower = password.toLowerCase();
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  const unique = new Set(password).size;

  // A long phrase of plain words is strong on length alone
  let points = password.length >= 20 ? 4 : password.length >= 16 ? 3 : password.length >= 12 ? 2 : 1;
  if (classes >= 3) points += 1;

  let hint = '';
  if (personalWords(context).some((word) => lower.includes(word))) {
    points = Math.min(points, 1);
    hint = 'Leave your name and email out of it.';
  } else if (COMMON.some((word) => lower.includes(word))) {
    points = Math.min(points, 1);
    hint = 'Avoid common words people guess first.';
  } else if (/(.)\1{3,}/.test(password) || unique <= 3) {
    points = Math.min(points, 1);
    hint = 'Avoid repeating the same character.';
  } else if (hasSequence(password)) {
    points = Math.min(points, 2);
    hint = 'Avoid runs like 1234 or abcd.';
  }

  const level = Math.max(1, Math.min(4, points)) as StrengthLevel;
  if (!hint) {
    if (level === 4) hint = 'Strong password.';
    else if (password.length < 12) hint = 'Longer is stronger. A short phrase works well.';
    else hint = 'Add a number or symbol, or a few more words.';
  }
  return { level, label: LABELS[level], hint };
}
