import { createContext, useContext, useRef, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { parseFileHref, type FileHref } from '../../shared/file-links.js';
import { isLocalImageFile, isLocalImagePath } from '../../shared/images.js';
import { svgAspectRatio, svgDataUrl, svgHasScript } from '../svg.js';
import { CodeBlock } from './CodeBlock.js';
import { Mermaid } from './Mermaid.js';

interface Props {
  content: string;
  /** Maps a local image path to a URL on this server; without it local images are not shown. */
  imageUrl?: (path: string) => string;
  /** Called with a file link's raw Markdown url and its parsed form; without it file links are not clickable. */
  onFileLink?: (href: string, ref: FileHref) => void;
}

/** Records a definition's url under its label; CommonMark uses the first definition of a label. */
function addDefinition(definitions: Map<string, string>, node: any) {
  const id = String(node.identifier).toLowerCase();
  if (!definitions.has(id)) definitions.set(id, node.url);
}

/**
 * Keeps each image's original Markdown URL (before URL normalisation) on the
 * element as data-raw-src, so the image endpoint gets exactly the path the text references.
 */
function remarkRawImageSrc() {
  return (tree: any) => {
    const definitions = new Map<string, string>();
    const refs: any[] = [];
    const walk = (node: any) => {
      if (node.type === 'definition') addDefinition(definitions, node);
      if (node.type === 'image') setRawSrc(node, node.url);
      if (node.type === 'imageReference') refs.push(node);
      if (Array.isArray(node.children)) node.children.forEach(walk);
    };
    walk(tree);
    for (const node of refs) {
      const url = definitions.get(String(node.identifier).toLowerCase());
      if (url) setRawSrc(node, url);
    }
  };
}

function setRawSrc(node: any, url: string) {
  node.data ??= {};
  node.data.hProperties = { ...(node.data.hProperties ?? {}), dataRawSrc: url };
}

/**
 * Keeps each link's original Markdown url (for a reference link, its definition's url) as
 * data-raw-href, since react-markdown's sanitised href can differ (Windows paths, brackets, decoding).
 */
function remarkRawLinkHref() {
  return (tree: any) => {
    const definitions = new Map<string, string>();
    const refs: any[] = [];
    const walk = (node: any) => {
      if (node.type === 'definition') addDefinition(definitions, node);
      if (node.type === 'link') setRawHref(node, node.url);
      if (node.type === 'linkReference') refs.push(node);
      if (Array.isArray(node.children)) node.children.forEach(walk);
    };
    walk(tree);
    for (const node of refs) {
      const url = definitions.get(String(node.identifier).toLowerCase());
      if (url !== undefined) setRawHref(node, url);
    }
  };
}

function setRawHref(node: any, url: string) {
  node.data ??= {};
  node.data.hProperties = { ...(node.data.hProperties ?? {}), dataRawHref: url };
}

function hastHasImage(node: any): boolean {
  if (!node) return false;
  if (node.type === 'element' && node.tagName === 'img') return true;
  return Array.isArray(node.children) && node.children.some(hastHasImage);
}

function hastText(node: any): string {
  if (!node) return '';
  if (node.type === 'text') return node.value;
  return Array.isArray(node.children) ? node.children.map(hastText).join('') : '';
}

function codeLanguage(code: any): string | undefined {
  const classes: unknown = code?.properties?.className;
  if (!Array.isArray(classes)) return undefined;
  const cls = classes.find((c) => typeof c === 'string' && c.startsWith('language-')) as string | undefined;
  return cls?.slice('language-'.length);
}

// Image src is never taken from the Markdown directly: the img renderer decides.
const urlTransform = (url: string, key: string, node: { tagName: string }) =>
  node.tagName === 'img' && key === 'src' ? null : defaultUrlTransform(url);

type ImageUrl = (path: string) => string;
const ImageUrlContext = createContext<ImageUrl | undefined>(undefined);

type FileLinkHandler = (href: string, ref: FileHref) => void;
const FileLinkHandlerContext = createContext<FileLinkHandler | undefined>(undefined);

function MarkdownLink({ node, href, children }: { node?: any; href?: string; children?: React.ReactNode }) {
  const onFileLink = useContext(FileLinkHandlerContext);
  const imageUrl = useContext(ImageUrlContext);
  const raw = (node?.properties as Record<string, unknown> | undefined)?.dataRawHref;
  const ref = typeof raw === 'string' ? parseFileHref(raw) : null;
  if (typeof raw === 'string' && ref) {
    const link = onFileLink ? (
      <button type="button" className="file-link" title={raw} onClick={() => onFileLink(raw, ref)}>
        {children}
      </button>
    ) : (
      <span className="file-link-disabled" title="Links inside a preview can't be opened">
        {children}
      </span>
    );
    // Agents often link the chart they saved instead of using image syntax: show it as the image.
    // A link that wraps an image already shows one picture.
    if (imageUrl && ref.line === undefined && isLocalImageFile(raw) && !hastHasImage(node)) {
      return <LinkedImage key={raw} src={imageUrl(raw)} link={link} />;
    }
    return link;
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/**
 * A link to a local image file, shown as the image with the link below it. Spans, not a figure, since the link
 * sits inside a paragraph. When the image does not load (missing file, not served), only the link remains.
 */
function LinkedImage({ src, link }: { src: string; link: React.ReactNode }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <>{link}</>;
  // The caption below names the image, so the alt text is empty instead of repeating it.
  return (
    <span className="linked-image">
      <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} />
      <span className="linked-image-caption">{link}</span>
    </span>
  );
}

function LocalImage({ node, alt }: { node?: any; alt?: string }) {
  const imageUrl = useContext(ImageUrlContext);
  const raw = (node?.properties as Record<string, unknown> | undefined)?.dataRawSrc;
  if (typeof raw === 'string' && imageUrl && isLocalImagePath(raw)) {
    return <img src={imageUrl(raw)} alt={alt ?? ''} loading="lazy" />;
  }
  return (
    <span className="img-blocked" title="External images are not loaded">
      [Image: {alt || 'untitled'}]
    </span>
  );
}

/**
 * SVG that draws itself with script. An <img> never runs script, so it is shown in /svg-frame instead:
 * sandbox="allow-scripts" without allow-same-origin gives the frame an opaque origin (no cookies, no
 * panel API), and the frame's own CSP blocks fetches and forms. The markup is posted to it once it
 * loads. The only thing the panel takes from the frame is its back/forward message (side mouse buttons
 * pressed over it; see nav-input.ts), which just moves between the panel's tabs. A second load means the script navigated the frame
 * (the panel's frame-src keeps that on this server): the frame is then removed for good.
 */
function ScriptedSvg({ code }: { code: string }) {
  // A different svg is a different frame (the loader takes one message only).
  return <ScriptedSvgFrame key={code} code={code} />;
}

function ScriptedSvgFrame({ code }: { code: string }) {
  const loads = useRef(0);
  const [navigated, setNavigated] = useState(false);
  const onLoad = (e: React.SyntheticEvent<HTMLIFrameElement>) => {
    loads.current += 1;
    if (loads.current > 1) {
      setNavigated(true);
      return;
    }
    // The frame's origin is opaque ("null"), so '*' is the only target origin that reaches it.
    e.currentTarget.contentWindow?.postMessage(code, '*');
  };
  if (navigated) {
    return (
      <figure className="svg-figure svg-figure-scripted">
        <figcaption>This scripted SVG tried to navigate away and was stopped.</figcaption>
      </figure>
    );
  }
  return (
    <figure className="svg-figure svg-figure-scripted">
      <iframe
        src="/svg-frame"
        sandbox="allow-scripts"
        title="SVG image (scripted)"
        referrerPolicy="no-referrer"
        style={{ aspectRatio: svgAspectRatio(code) ?? '4 / 3' }}
        onLoad={onLoad}
      />
      <figcaption>Scripted SVG, run in an isolated frame</figcaption>
    </figure>
  );
}

/**
 * Module-level on purpose: react-markdown uses these functions as component types, so a new object
 * per render would remount every code block, diagram and link on each parent re-render (which
 * replaces their DOM and drops the user's text selection). imageUrl reaches the img renderer via context.
 */
const components: Components = {
  pre({ node }) {
    const code = node?.children?.[0] as any;
    if (!code || code.type !== 'element' || code.tagName !== 'code') return <pre>{hastText(node)}</pre>;
    const text = hastText(code).replace(/\n$/, '');
    const lang = codeLanguage(code);
    if (lang === 'mermaid') return <Mermaid code={text} />;
    if (lang === 'svg') {
      if (svgHasScript(text)) return <ScriptedSvg code={text} />;
      return (
        <figure className="svg-figure">
          <img src={svgDataUrl(text)} alt="SVG image" />
        </figure>
      );
    }
    return <CodeBlock code={text} lang={lang} head />;
  },
  img: LocalImage,
  a: MarkdownLink,
};

const remarkPlugins = [remarkGfm, remarkRawImageSrc, remarkRawLinkHref];

export function Markdown({ content, imageUrl, onFileLink }: Props) {
  return (
    <ImageUrlContext.Provider value={imageUrl}>
      <FileLinkHandlerContext.Provider value={onFileLink}>
      <div className="markdown">
        <ReactMarkdown remarkPlugins={remarkPlugins} urlTransform={urlTransform} components={components}>
          {content}
        </ReactMarkdown>
      </div>
      </FileLinkHandlerContext.Provider>
    </ImageUrlContext.Provider>
  );
}
