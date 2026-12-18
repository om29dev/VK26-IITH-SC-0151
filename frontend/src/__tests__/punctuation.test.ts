import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Dashes, arrows, dots, bullets and emoji that do not belong in text a person reads.
// Built from code points so this file does not trip its own check.
const banned = new RegExp(
  `[${String.fromCodePoint(0x2013, 0x2014, 0x2022, 0x00b7)}${String.fromCodePoint(0x2190)}-${String.fromCodePoint(0x21ff)}` +
    `${String.fromCodePoint(0x2600)}-${String.fromCodePoint(0x27bf)}${String.fromCodePoint(0x1f300)}-${String.fromCodePoint(0x1faff)}]`,
  'u'
);

const files = (path: string): string[] =>
  statSync(path).isDirectory() ? readdirSync(path).flatMap((name) => files(join(path, name))) : [path];

describe('plain punctuation', () => {
  it('is used in every frontend source file', () => {
    const sources = ['src', 'index.html', 'README.md'].flatMap((entry) => files(resolve(process.cwd(), entry)));
    const offenders = sources
      .filter((path) => /\.(tsx?|css|html|md)$/.test(path))
      .flatMap((path) =>
        readFileSync(path, 'utf-8')
          .split('\n')
          .flatMap((line, i) => (banned.test(line) ? [`${path}:${i + 1}`] : []))
      );
    expect(offenders).toEqual([]);
  });
});
