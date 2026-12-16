/**
 * Plugins whose fence renderers also run in the editor preview (browser), with the languages
 * they draw. Shared by the dashboard layout (server: which of them are enabled) and the
 * preview (client: loads a renderer only when the text has one of its fences).
 */
export const CLIENT_FENCE_PLUGINS = [{ plugin: 'kumihimo', langs: ['kumihimo', 'khm'] }] as const;

export type ClientFencePlugin = (typeof CLIENT_FENCE_PLUGINS)[number]['plugin'];
