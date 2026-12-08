// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { TOUR_PARTS, TOUR_STEPS, autoParts, findTarget, replaySteps, targetVisible, type TourPartId } from '../../src/web/tour.js';

const all = () => true;
const only = (...parts: TourPartId[]) => (p: TourPartId) => parts.includes(p);
const TARGETS = ['sessions', 'toolbar', 'sidebar-actions', 'tour-button', 'conversation-head', 'tabs', 'reply', 'thread-bar', 'thread'];

afterEach(() => {
  document.body.innerHTML = '';
});

describe('autoParts', () => {
  it('starts nothing while tour progress is unknown', () => {
    expect(autoParts(undefined, false, all)).toEqual([]);
  });

  it('starts nothing once the user skipped', () => {
    expect(autoParts([], true, all)).toEqual([]);
  });

  it('plays every unseen available part in one go', () => {
    expect(autoParts([], false, all)).toEqual(['basics', 'reading', 'threads']);
  });

  it('stops before the first part that is not available', () => {
    expect(autoParts([], false, only('basics'))).toEqual(['basics']);
    expect(autoParts([], false, only('basics', 'threads'))).toEqual(['basics']);
  });

  it('waits while the next unseen part is not available', () => {
    expect(autoParts(['basics'], false, only('basics', 'threads'))).toEqual([]);
  });

  it('continues with the next unseen part', () => {
    expect(autoParts(['basics'], false, all)).toEqual(['reading', 'threads']);
  });

  it('starts nothing once every part was seen', () => {
    expect(autoParts(['basics', 'reading', 'threads'], false, all)).toEqual([]);
  });

  it('ignores part ids it does not know', () => {
    expect(autoParts(['later-part'], false, only('basics'))).toEqual(['basics']);
  });
});

describe('replaySteps', () => {
  it('plays the available parts and names the missing ones at the end', () => {
    const steps = replaySteps(only('basics'));
    expect(steps.slice(0, TOUR_STEPS.basics.length)).toEqual(TOUR_STEPS.basics);
    const last = steps[steps.length - 1];
    expect(steps).toHaveLength(TOUR_STEPS.basics.length + 1);
    expect(last.part).toBeNull();
    expect(last.title).toBe("That's the tour");
    expect(last.body).toContain('Open a conversation');
    expect(last.body).toContain('Ask a question about a passage');
  });

  it('ends with the replay hint when every part is available', () => {
    const steps = replaySteps(all);
    expect(steps).toHaveLength(TOUR_STEPS.basics.length + TOUR_STEPS.reading.length + TOUR_STEPS.threads.length + 1);
    expect(steps[steps.length - 1].body).toContain('Press Tour');
  });
});

describe('steps', () => {
  it('belong to their part and point at known targets', () => {
    for (const part of TOUR_PARTS) {
      expect(TOUR_STEPS[part].length).toBeGreaterThanOrEqual(2);
      for (const step of TOUR_STEPS[part]) {
        expect(step.part).toBe(part);
        if (step.target !== null) expect(TARGETS).toContain(step.target);
        expect(step.title.length).toBeGreaterThan(0);
        expect(step.body.length).toBeGreaterThan(0);
      }
    }
  });

  it('open the sidebar only for sidebar targets', () => {
    const sidebar = new Set(['sessions', 'toolbar', 'sidebar-actions', 'tour-button']);
    for (const part of TOUR_PARTS) for (const step of TOUR_STEPS[part]) expect(step.needsSidebar).toBe(step.target !== null && sidebar.has(step.target));
  });

  it('start with a centred welcome', () => {
    expect(TOUR_STEPS.basics[0]).toMatchObject({ target: null, title: 'Welcome to Agent Console' });
  });
});

describe('targets', () => {
  it('findTarget finds the marked element', () => {
    document.body.innerHTML = '<div data-tour="reply" id="r"></div>';
    expect(findTarget('reply')?.id).toBe('r');
    expect(findTarget('tabs')).toBeNull();
  });

  it('targetVisible needs the element rendered', () => {
    document.body.innerHTML = '<div data-tour="reply"></div>';
    const el = document.querySelector('[data-tour="reply"]')!;
    el.getClientRects = () => [{}] as unknown as DOMRectList;
    expect(targetVisible('reply')).toBe(true);
    el.getClientRects = () => [] as unknown as DOMRectList;
    expect(targetVisible('reply')).toBe(false);
    expect(targetVisible('tabs')).toBe(false);
  });
});
