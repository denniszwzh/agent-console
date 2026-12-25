// The browser half of scripts/readme-media.mjs: drives the demo panel and writes the README's pictures.
// For one theme it records the demo animation as a GIF and takes two screenshots.
import fs from 'node:fs';
import path from 'node:path';

const VIEWPORT = { width: 1040, height: 700 };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Drawn into the page for the animation: a pointer (a headless browser's screenshots show none of their own) and a
 * caption naming the step. The "Thread answered" cards are hidden after the first one, so they do not pile up.
 */
const OVERLAY = `
  const pointer = document.createElement('div');
  pointer.id = 'demo-pointer';
  pointer.style.cssText = 'position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;pointer-events:none;';
  pointer.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 22" width="22" height="22"><path d="M3 2 L3 17 L7.2 13.4 L9.9 19.6 L12.6 18.4 L9.9 12.4 L15.4 12.2 Z" fill="#111" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  const caption = document.createElement('div');
  caption.id = 'demo-caption';
  caption.style.cssText = 'position:fixed;right:14px;bottom:8px;z-index:2147483646;pointer-events:none;padding:5px 13px;border-radius:15px;background:#c96442;color:#fff;font:600 13px/1.4 system-ui,sans-serif;box-shadow:0 1px 4px rgba(0,0,0,.25);';
  const style = document.createElement('style');
  style.textContent = 'body.demo-quiet .notifications { display: none !important; }';
  document.body.append(pointer, caption);
  document.head.append(style);
`;

/** Collects the frames of the animation: a screenshot and how long it stays on screen. */
class Recorder {
  constructor(page) {
    this.page = page;
    this.frames = [];
    this.x = 0;
    this.y = 0;
  }

  async frame(ms) {
    this.frames.push({ png: await this.page.screenshot({ type: 'png' }), ms });
  }

  caption(text) {
    return this.page.evaluate((t) => {
      document.getElementById('demo-caption').textContent = t;
    }, text);
  }

  async place(x, y) {
    this.x = x;
    this.y = y;
    await this.page.mouse.move(x, y);
    await this.page.evaluate(([px, py]) => {
      document.getElementById('demo-pointer').style.transform = `translate(${px - 3}px, ${py - 2}px)`;
    }, [x, y]);
  }

  /** Glides the pointer to a point, easing in and out. */
  async glide(x, y, steps = 10) {
    const [x0, y0] = [this.x, this.y];
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      await this.place(x0 + (x - x0) * e, y0 + (y - y0) * e);
      await this.frame(40);
    }
  }

  /** Glides to the middle of an element and clicks it. */
  async click(locator, steps = 9) {
    const box = await locator.boundingBox();
    await this.glide(box.x + box.width / 2, box.y + box.height / 2, steps);
    await this.frame(220);
    await locator.click();
  }

  /** Records what the page does by itself for a while, at the pace it really happens. */
  async watch(totalMs, everyMs = 130) {
    const end = Date.now() + totalMs;
    let last = Date.now();
    while (Date.now() < end) {
      await sleep(everyMs);
      const png = await this.page.screenshot({ type: 'png' });
      const now = Date.now();
      this.frames.push({ png, ms: now - last });
      last = now;
    }
  }

  /** Scrolls the conversation by a distance, in eased steps. */
  async scroll(distance) {
    if (Math.abs(distance) < 1) return;
    const steps = Math.max(5, Math.min(20, Math.round(Math.abs(distance) / 45)));
    let done = 0;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const target = Math.round(distance * e);
      await this.page.evaluate((dy) => {
        document.querySelector('.stream').scrollTop += dy;
      }, target - done);
      done = target;
      await this.frame(40);
    }
  }

  /** Scrolls until the bottom of an element (the last match of the selector) is inside the conversation's view. */
  async reveal(selector, margin = 26) {
    const overflow = await this.page.evaluate(([sel, m]) => {
      const el = [...document.querySelectorAll(sel)].at(-1);
      const stream = document.querySelector('.stream');
      if (!el || !stream) return 0;
      return Math.ceil(el.getBoundingClientRect().bottom - stream.getBoundingClientRect().bottom + m);
    }, [selector, margin]);
    if (overflow > 0) await this.scroll(overflow);
  }

  /** Types into the focused field, a few characters per frame. */
  async type(text) {
    for (let i = 0; i < text.length; i += 4) {
      await this.page.keyboard.type(text.slice(i, i + 4));
      await this.frame(60);
    }
    await this.frame(380);
  }

  /** Drags over a phrase to select it, then opens the composer with the "Ask" button that appears. */
  async selectAndAsk(root, phrase) {
    const ends = await this.page.evaluate(([sel, text]) => {
      for (const top of document.querySelectorAll(sel)) {
        const walker = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.data.indexOf(text);
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + text.length);
          const rects = range.getClientRects();
          if (!rects.length) continue; // In a tab that is not shown.
          const first = rects[0];
          const last = rects[rects.length - 1];
          return { from: [first.left + 1, first.top + first.height / 2], to: [last.right, last.top + last.height / 2] };
        }
      }
      return null;
    }, [root, phrase]);
    if (!ends) throw new Error(`The phrase "${phrase}" is not on the page (inside ${root}).`);
    await this.glide(...ends.from, 12);
    await this.frame(220);
    await this.page.mouse.down();
    await this.glide(...ends.to, 10);
    await this.page.mouse.up();
    await this.page.waitForSelector('.ask-selection');
    await this.frame(600);
    await this.click(this.page.locator('.ask-selection'), 7);
    await this.page.waitForSelector('.composer textarea');
    await sleep(200);
    await this.reveal('.composer');
    await this.frame(450);
  }

  /** Sends the question in the open composer and records until one more answer is on the page. */
  async sendAndWait() {
    const before = await this.page.locator('.msg-assistant').count();
    await this.click(this.page.locator('.composer .btn.primary'), 7);
    await this.place(this.x + 60, this.y + 44);
    const answered = this.page.waitForFunction((n) => document.querySelectorAll('.msg-assistant').length > n, before, { timeout: 15_000 });
    let done = false;
    answered.then(() => {
      done = true;
    });
    while (!done) await this.watch(260);
    await answered;
    await this.watch(500);
  }
}

/** Writes the frames as a GIF with one palette; pixels that did not change since the frame before are transparent. */
function writeGif(file, frames, { GIFEncoder, quantize, applyPalette }, PNG) {
  const decode = (i) => PNG.sync.read(frames[i].png);
  const { width, height } = decode(0);
  // The palette comes from a few frames spread over the animation; 255 colours, the last slot means "unchanged".
  const picks = [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => decode(Math.round(t * (frames.length - 1))).data);
  const palette = quantize(Buffer.concat(picks), 255, { format: 'rgb565' });
  const colours = palette.slice();
  while (palette.length < 256) palette.push([0, 0, 0]);
  const TRANSPARENT = 255;

  const gif = GIFEncoder();
  let shown = null;
  let pending = null; // The frame not written yet: an identical next frame only lengthens it.
  const flush = () => {
    if (!pending) return;
    gif.writeFrame(pending.index, width, height, { palette: pending.first ? palette : undefined, delay: pending.ms, transparent: !pending.first, transparentIndex: TRANSPARENT, dispose: 1 });
    pending = null;
  };
  for (let i = 0; i < frames.length; i++) {
    const index = applyPalette(decode(i).data, colours, 'rgb565');
    if (!shown) {
      pending = { index, ms: frames[i].ms, first: true };
      shown = index;
      continue;
    }
    const delta = new Uint8Array(index.length);
    let changed = false;
    for (let p = 0; p < index.length; p++) {
      if (index[p] === shown[p]) delta[p] = TRANSPARENT;
      else {
        delta[p] = index[p];
        changed = true;
      }
    }
    if (!changed) {
      pending.ms += frames[i].ms;
      continue;
    }
    flush();
    pending = { index: delta, ms: frames[i].ms, first: false };
    shown = index;
  }
  flush();
  gif.finish();
  fs.writeFileSync(file, gif.bytes());
}

/** Scrolls the conversation at once, so the element sits a given distance below the top of the scroll area. */
function scrollTo(page, selector, offset) {
  return page.evaluate(([sel, off]) => {
    const stream = document.querySelector('.stream');
    stream.scrollTop += document.querySelector(sel).getBoundingClientRect().top - stream.getBoundingClientRect().top - off;
  }, [selector, offset]);
}

async function openPanel(browser, base, token, theme, scale) {
  const context = await browser.newContext({ viewport: VIEWPORT, colorScheme: theme, deviceScaleFactor: scale });
  const page = await context.newPage();
  await page.goto(`${base}/auth?token=${token}`);
  await page.waitForSelector('.turn-open .block-body');
  await page.waitForSelector('.turn-open figure.mermaid svg'); // The Mermaid diagram is drawn.
  await sleep(600);
  return { context, page };
}

/** The animation, in four steps: ask about a passage, follow up, ask about the answer, ask inside a changed file. */
async function recordStory(page, story) {
  const rec = new Recorder(page);
  await page.evaluate(OVERLAY);
  await scrollTo(page, '.turn-open', 0);
  await rec.place(770, 480);
  await rec.caption('1 · Ask about a passage');
  await sleep(300);
  await rec.frame(1200);

  // 1. Select a passage of the reply and ask about it.
  await rec.selectAndAsk('.turn-open .turn-reply', story.ask.passage);
  await rec.type(story.ask.question);
  await rec.sendAndWait();
  await rec.watch(700);
  // The "Thread answered" card lies over the answer: dismiss it, and keep later ones out of the picture.
  const close = page.locator('.notification-close').first();
  if (await close.count()) {
    await rec.click(close, 9);
    await page.evaluate(() => document.body.classList.add('demo-quiet'));
    await sleep(250);
  }
  await rec.reveal('.turn-open .thread');
  await rec.frame(1500);

  // 2. Follow up in the same thread.
  await rec.caption('2 · Follow up');
  await rec.frame(500);
  await rec.click(page.locator('.turn-open .thread .thread-actions .btn', { hasText: 'Follow up' }).first());
  await page.waitForSelector('.composer textarea');
  await sleep(200);
  await rec.reveal('.composer');
  await rec.frame(400);
  await rec.type(story.followUp.question);
  await rec.sendAndWait();
  await rec.reveal('.turn-open .thread');
  await rec.frame(1500);

  // 3. Ask about a phrase of that answer: a nested thread.
  await rec.caption('3 · Ask about the answer');
  await rec.frame(500);
  await rec.selectAndAsk('.turn-open .thread .msg-assistant', story.nested.passage);
  await rec.type(story.nested.question);
  await rec.sendAndWait();
  await rec.reveal('.turn-open .thread .thread');
  await rec.frame(1800);

  // 4. Open a file changed in this turn, from the end of the reply, and ask inside it.
  await rec.caption('4 · Open a changed file and ask there');
  await rec.frame(500);
  await rec.reveal('.turn-open .turn-files', 14);
  await rec.frame(500);
  await rec.click(page.locator('.turn-open .turn-file', { hasText: story.file.name }).first());
  await page.locator('.source:visible').first().waitFor();
  await sleep(500);
  await rec.frame(900);
  await rec.selectAndAsk('.source', story.file.passage);
  await rec.type(story.file.question);
  await rec.sendAndWait();
  await page.evaluate(() => [...document.querySelectorAll('.source .thread')].find((t) => t.offsetParent)?.scrollIntoView({ block: 'end' }));
  await rec.glide(Math.min(rec.x, 900) - 160, Math.min(rec.y, 600), 8);
  await rec.frame(5000);
  return rec.frames;
}

export async function capture({ base, token, theme, outDir, browser: channel, story, require, framesDir }) {
  const { chromium } = require('playwright-core');
  const gifenc = require('gifenc');
  const { PNG } = require('pngjs');
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ channel });
  try {
    // The animation, at the panel's own size.
    {
      const { context, page } = await openPanel(browser, base, token, theme, 1);
      const frames = await recordStory(page, story);
      const file = path.join(outDir, `demo-${theme}.gif`);
      writeGif(file, frames, gifenc, PNG);
      if (framesDir) {
        fs.mkdirSync(framesDir, { recursive: true });
        frames.forEach((f, i) => fs.writeFileSync(path.join(framesDir, `${theme}-${String(i).padStart(3, '0')}.png`), f.png));
      }
      const seconds = Math.round(frames.reduce((sum, f) => sum + f.ms, 0) / 1000);
      console.log(`${path.relative(process.cwd(), file)}: ${frames.length} frames, ${seconds} s, ${Math.round(fs.statSync(file).size / 1024)} KB`);
      await context.close();
    }
    // Screenshots, at twice the size so they stay sharp. The threads asked above are still there.
    {
      const { context, page } = await openPanel(browser, base, token, theme, 2);
      await scrollTo(page, '.turn-open figure.mermaid', 70);
      await sleep(300);
      await page.screenshot({ path: path.join(outDir, `reply-${theme}.png`) });
      // The tab's name is the file name, then its thread counts ("applyCoupon.ts 1 answered").
      const escaped = story.file.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      await page.getByRole('tab', { name: new RegExp(`^${escaped}(\\s|$)`) }).click();
      await page.locator('.source:visible .thread').first().waitFor();
      await page.evaluate(() => [...document.querySelectorAll('.source .thread')].find((t) => t.offsetParent).scrollIntoView({ block: 'end' }));
      await sleep(600);
      await page.screenshot({ path: path.join(outDir, `files-${theme}.png`) });
      await context.close();
    }
  } finally {
    await browser.close();
  }
}
