import { describe, expect, it } from 'vitest';
import { DRAWING_RULES, mentionsDrawing, panelDrawingContext } from '../../src/shared/drawing.js';

describe('mentionsDrawing', () => {
  it('matches drawing requests in Chinese and English', () => {
    for (const p of [
      '請把波段畫給我看',
      '繪製 K 線',
      '產生一張圖',
      '你可以直接透過SVG畫出',
      'draw the waves',
      'plot the closes',
      'make a chart',
      'a sequence diagram please',
      'show it as a graph',
      'visualize this',
      '視覺化結果',
      'a flowchart of the login',
      'show a histogram',
      'sketch the layout',
      '畫出 ABC 波',
      '用地圖標出來',
    ]) {
      expect(mentionsDrawing(p), p).toBe(true);
    }
  });

  it('ignores prompts that do not ask for a picture', () => {
    for (const p of [
      'fix the failing test',
      '他的意圖是什麼',
      '試圖連線失敗',
      '企圖',
      '',
      'withdrawal limits',
      '照計畫進行',
      '這個畫面怎麼改',
      '附上截圖',
      'the drawer does not close',
      'add a GraphQL endpoint',
      'graphics driver',
      'the project charter',
    ]) {
      expect(mentionsDrawing(p), p).toBe(false);
    }
  });
});

describe('DRAWING_RULES', () => {
  it('asks for a complete static svg with precomputed coordinates and no scripts', () => {
    expect(DRAWING_RULES).toContain('```svg');
    expect(DRAWING_RULES).toContain('```mermaid');
    expect(DRAWING_RULES).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(DRAWING_RULES).toContain('viewBox');
    expect(DRAWING_RULES).toMatch(/no <script>/);
    expect(DRAWING_RULES).toMatch(/compute every coordinate/i);
  });
});

describe('panelDrawingContext', () => {
  it('adds the rules, image syntax for saved files and what the panel does not show', () => {
    const c = panelDrawingContext();
    expect(c).toContain(DRAWING_RULES);
    expect(c).toContain('![');
    expect(c).toMatch(/tool output/i);
    // Codex caps model-visible hook output at about 2500 tokens; stay far below.
    expect(c.length).toBeLessThan(2000);
  });
});
