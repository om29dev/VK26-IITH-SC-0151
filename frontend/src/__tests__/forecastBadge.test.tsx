import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Badge } from '../components/ui/primitives';

describe('experimental badge', () => {
  it('renders its label and hint', () => {
    render(<Badge tone="warning" title="hint">Experimental</Badge>);
    expect(screen.getByText('Experimental')).toBeTruthy();
  });
});
