/**
 * The one message the panel takes from a scripted-SVG frame (/svg-frame): a mouse side button or a back/forward
 * key pressed over the frame, which the frame swallows and hands on, so the browser does not leave the panel.
 * Shape: `{ type: FRAME_NAV_MESSAGE, direction: 'back' | 'forward' }`. It only moves between the panel's tabs.
 */
export const FRAME_NAV_MESSAGE = 'agent-console:navigate';
