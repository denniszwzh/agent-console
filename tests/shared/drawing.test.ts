import { describe, expect, it } from 'vitest';
import {
  DRAWING_RULES,
  drawingHintsApply,
  mentionsDrawing,
  panelDrawingContext,
  resolveDrawingHints,
} from '../../src/shared/drawing.js';

describe('drawingHints', () => {
  it('resolves the configured mode, defaulting to on', () => {
    expect(resolveDrawingHints('off')).toBe('off');
    expect(resolveDrawingHints('skip-claude-desktop')).toBe('skip-claude-desktop');
    expect(resolveDrawingHints('on')).toBe('on');
    for (const v of [undefined, null, false, true, 'OFF', 'desktop', 0]) expect(resolveDrawingHints(v), String(v)).toBe('on');
  });

  it('applies the mode per agent and entrypoint', () => {
    const desktop = { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' };
    const cli = { CLAUDE_CODE_ENTRYPOINT: 'cli' };
    expect(drawingHintsApply('on', 'claude', desktop)).toBe(true);
    expect(drawingHintsApply('on', 'codex', {})).toBe(true);
    expect(drawingHintsApply('off', 'claude', cli)).toBe(false);
    expect(drawingHintsApply('off', 'codex', {})).toBe(false);
    expect(drawingHintsApply('skip-claude-desktop', 'claude', desktop)).toBe(false);
    expect(drawingHintsApply('skip-claude-desktop', 'claude', cli)).toBe(true);
    expect(drawingHintsApply('skip-claude-desktop', 'claude', {})).toBe(true);
    // A Codex session started from a Claude Desktop shell inherits the variable but is not a Claude Desktop session.
    expect(drawingHintsApply('skip-claude-desktop', 'codex', desktop)).toBe(true);
  });

  it('skip-claude-desktop also leaves out Claude sessions opened by Orca', () => {
    const chat = { CLAUDE_CODE_ENTRYPOINT: 'orca' };
    const terminal = { CLAUDE_CODE_ENTRYPOINT: 'cli', ORCA_PANE_KEY: 'tab:leaf' };
    const scrubbed = { CLAUDE_CODE_ENTRYPOINT: 'cli', ORCA_AGENT_PANE: 'tab:leaf' };
    for (const env of [chat, terminal, scrubbed]) {
      expect(drawingHintsApply('skip-claude-desktop', 'claude', env), JSON.stringify(env)).toBe(false);
      expect(drawingHintsApply('on', 'claude', env), JSON.stringify(env)).toBe(true);
      expect(drawingHintsApply('skip-claude-desktop', 'codex', env), JSON.stringify(env)).toBe(true);
    }
  });

  it('does not take other ORCA_* variables or an editor started from an Orca terminal for an Orca session', () => {
    for (const env of [
      { CLAUDE_CODE_ENTRYPOINT: 'cli', ORCA_USER_DATA_PATH: 'x', ORCA_APP_VERSION: '1' },
      { CLAUDE_CODE_ENTRYPOINT: 'cli', ORCA_PANE_KEY: '' },
      { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode', ORCA_PANE_KEY: 'tab:leaf' },
    ]) {
      expect(drawingHintsApply('skip-claude-desktop', 'claude', env), JSON.stringify(env)).toBe(true);
    }
  });
});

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
