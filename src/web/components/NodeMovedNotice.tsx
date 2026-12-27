import type { NodeStatus } from '../../shared/types.js';
import { Callout } from './Callout.js';

/**
 * Says that the Node.js the server runs on was moved or removed. It cannot be dismissed: it goes once that is mended.
 * The status region is always there, so screen readers announce the notice when it appears in it.
 */
export function NodeMovedNotice({ status }: { status: NodeStatus | null }) {
  return (
    <div className="node-moved-notice" role="status">
      {status?.moved && (
        <Callout tone="warn" title="Node.js was moved or removed. Restart Agent Console.">
          On the computer that runs Agent Console,{' '}
          {status.startsAtLogin ? (
            <>
              run <code>agent-console setup --autostart</code>, then stop Agent Console and start it again.
            </>
          ) : (
            'stop it and start it again.'
          )}{' '}
          Until then, new replies may not appear here, and you cannot ask Claude questions.
        </Callout>
      )}
    </div>
  );
}
