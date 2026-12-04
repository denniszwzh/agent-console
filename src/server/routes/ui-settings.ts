import type { FastifyInstance } from 'fastify';
import { parseUiSettingsPatch } from '../../shared/ui-settings.js';
import type { EventBus } from '../events.js';
import type { UiSettingsStore } from '../ui-settings.js';

export function registerUiSettingsRoutes(app: FastifyInstance, deps: { settings: UiSettingsStore; bus: EventBus }): void {
  const { settings, bus } = deps;

  app.get('/api/ui-settings', async () => settings.get());

  app.put('/api/ui-settings', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    const parsed = parseUiSettingsPatch(req.body);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
    let result;
    try {
      result = settings.update(parsed.patch);
    } catch (e) {
      req.log.error({ err: e }, 'ui settings could not be saved');
      return reply.code(500).send({ error: 'settings could not be saved' });
    }
    if (!result.ok) return reply.code(409).send(result.current);
    bus.emit({ type: 'ui-settings.updated', settings: result.settings });
    return result.settings;
  });
}
