import { activityPub } from '@m-ai-blog/plugin-activitypub';
import { i18n } from '@m-ai-blog/plugin-i18n';
import { kumihimo } from '@m-ai-blog/plugin-kumihimo';
import { zennImport } from '@m-ai-blog/plugin-zenn-import';
import { defineConfig } from '@m-ai-blog/plugin-sdk';

// Native plugins built into this deployment. Each one can still be switched off
// (and configured) at /admin/plugins.
export default defineConfig({
  plugins: [activityPub, i18n, zennImport, kumihimo],
});
