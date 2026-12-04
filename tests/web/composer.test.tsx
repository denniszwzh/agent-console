// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Composer } from '../../src/web/components/Composer.js';

afterEach(cleanup);

describe('Composer', () => {
  it('says which keys send and cancel on the buttons themselves', () => {
    render(<Composer placeholder="Ask…" submitLabel="Send" onSubmit={() => {}} onCancel={() => {}} />);
    expect(screen.getByRole('button', { name: 'Send' }).getAttribute('title')).toBe('Send (Ctrl+Enter)');
    expect(screen.getByRole('button', { name: 'Cancel' }).getAttribute('title')).toBe('Cancel (Esc)');
  });
});
