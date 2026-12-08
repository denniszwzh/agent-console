// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Tour } from '../../src/web/components/Tour.js';
import type { TourStep } from '../../src/web/tour.js';

const steps: TourStep[] = [
  { part: 'basics', target: null, needsSidebar: false, title: 'First', body: 'First body' },
  { part: 'basics', target: 'sessions', needsSidebar: true, title: 'Second', body: 'Second body' },
  { part: 'reading', target: 'tabs', needsSidebar: false, title: 'Third', body: 'Third body' },
];

let target: HTMLElement;

/** Puts a rendered element marked `data-tour="sessions"` on the page. */
function addTarget() {
  target = document.createElement('div');
  target.dataset.tour = 'sessions';
  target.getBoundingClientRect = () => ({ top: 100, left: 20, right: 220, bottom: 300, width: 200, height: 200, x: 20, y: 100, toJSON() {} }) as DOMRect;
  target.getClientRects = () => [target.getBoundingClientRect()] as unknown as DOMRectList;
  document.body.append(target);
}

beforeEach(() => {
  addTarget();
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

const card = () => screen.getByRole('dialog');

describe('Tour', () => {
  it('shows the first step and reports it', () => {
    const onStep = vi.fn();
    render(<Tour steps={steps} onStep={onStep} onClose={() => {}} />);
    expect(screen.getByText('First')).toBeTruthy();
    expect(screen.getByText('1 / 3')).toBeTruthy();
    expect(onStep).toHaveBeenLastCalledWith(steps[0], 0);
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  });

  it('moves forward and back', () => {
    const onStep = vi.fn();
    render(<Tour steps={steps} onStep={onStep} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Second')).toBeTruthy();
    expect(screen.getByText('2 / 3')).toBeTruthy();
    expect(onStep).toHaveBeenLastCalledWith(steps[1], 1);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByText('First')).toBeTruthy();
  });

  it('moves with the arrow keys', () => {
    render(<Tour steps={steps} onClose={() => {}} />);
    fireEvent.keyDown(card(), { key: 'ArrowRight' });
    expect(screen.getByText('Second')).toBeTruthy();
    fireEvent.keyDown(card(), { key: 'ArrowLeft' });
    expect(screen.getByText('First')).toBeTruthy();
  });

  it('ends with Done instead of Skip on the last step', () => {
    const onClose = vi.fn();
    render(<Tour steps={steps} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.queryByRole('button', { name: 'Skip tour' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith('done');
  });

  it('reports Skip tour as a skip', () => {
    const onClose = vi.fn();
    render(<Tour steps={steps} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }));
    expect(onClose).toHaveBeenCalledWith('skip');
  });

  it('reports Escape as a close, not a skip', () => {
    const onClose = vi.fn();
    render(<Tour steps={steps} onClose={onClose} />);
    fireEvent.keyDown(card(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledWith('close');
  });

  it('centres a step without a target and dims the whole page', () => {
    render(<Tour steps={steps} onClose={() => {}} />);
    expect(card().classList.contains('is-centered')).toBe(true);
    expect(document.querySelector('.tour-spotlight')).toBeNull();
  });

  it('spotlights the target of a step', () => {
    render(<Tour steps={steps} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    const spot = document.querySelector<HTMLElement>('.tour-spotlight');
    expect(spot).not.toBeNull();
    expect(spot!.style.top).toBe('94px');
    expect(spot!.style.left).toBe('14px');
    expect(card().classList.contains('is-centered')).toBe(false);
  });

  it('centres a step whose target is not on the page', () => {
    render(<Tour steps={steps} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Third')).toBeTruthy();
    expect(document.querySelector('.tour-spotlight')).toBeNull();
    expect(card().classList.contains('is-centered')).toBe(true);
  });

  it('centres the card when the target goes away while it shows', () => {
    render(<Tour steps={steps} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(document.querySelector('.tour-spotlight')).not.toBeNull();
    target.remove();
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(document.querySelector('.tour-spotlight')).toBeNull();
    expect(card().classList.contains('is-centered')).toBe(true);
  });

  it('treats a hidden target as missing', () => {
    target.getClientRects = () => [] as unknown as DOMRectList;
    render(<Tour steps={steps} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(document.querySelector('.tour-spotlight')).toBeNull();
  });

  it('names and describes the card', () => {
    render(<Tour steps={steps} onClose={() => {}} />);
    const dialog = card();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe('First');
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toBe('First body');
  });

  it('puts focus on the main button', () => {
    render(<Tour steps={steps} onClose={() => {}} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next' }));
  });

  it('spotlights a target that appears after its step showed (a sidebar opened for it)', async () => {
    target.remove();
    render(<Tour steps={steps} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(document.querySelector('.tour-spotlight')).toBeNull();
    await act(async () => {
      addTarget();
    });
    expect(document.querySelector('.tour-spotlight')).not.toBeNull();
    expect(card().classList.contains('is-centered')).toBe(false);
  });
});
