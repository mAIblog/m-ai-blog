import { activityPub } from '@m-ai-blog/plugin-activitypub';
import { defineConfig } from '@m-ai-blog/plugin-sdk';

// Native plugins built into this deployment. Each one can still be switched off
// (and configured) at /admin/plugins.
export default defineConfig({
  plugins: [activityPub],
});
