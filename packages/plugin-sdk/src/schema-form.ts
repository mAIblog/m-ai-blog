import { z } from 'zod';
import type { AdminPanel, AnyPlugin, PluginInfo, SettingsField } from './types.ts';

interface JsonSchemaNode {
  type?: string | string[];
  title?: string;
  description?: string;
  enum?: unknown[];
  items?: JsonSchemaNode;
  properties?: Record<string, JsonSchemaNode>;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
}

const humanize = (key: string): string =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());

function toField(key: string, node: JsonSchemaNode): SettingsField | null {
  const type = Array.isArray(node.type) ? node.type.find((t) => t !== 'null') : node.type;
  const base = {
    key,
    label: node.title ?? humanize(key),
    description: node.description ?? null,
  };
  if (node.enum?.every((v) => typeof v === 'string')) {
    return { ...base, type: 'select', options: node.enum as string[] };
  }
  switch (type) {
    case 'boolean':
      return { ...base, type: 'boolean' };
    case 'integer':
    case 'number':
      return {
        ...base,
        type: 'number',
        ...(node.minimum !== undefined && { min: node.minimum }),
        ...(node.maximum !== undefined && { max: node.maximum }),
      };
    case 'string':
      return { ...base, type: (node.maxLength ?? 0) > 200 ? 'text' : 'string' };
    case 'array':
      return node.items?.type === 'string' ? { ...base, type: 'string-list' } : null;
    default:
      return null;
  }
}

/** Form fields of a settings schema (zod object -> JSON Schema -> fields). */
export function settingsFields(schema: z.ZodType | undefined): SettingsField[] {
  if (!schema) return [];
  let json: JsonSchemaNode;
  try {
    json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchemaNode;
  } catch {
    return [];
  }
  return Object.entries(json.properties ?? {}).flatMap(([key, node]) => {
    const field = toField(key, node);
    return field ? [field] : [];
  });
}

export function settingsPanels(plugin: AnyPlugin): PluginInfo['panels'] {
  const fields = settingsFields(plugin.settingsSchema);
  if (fields.length === 0) return [];
  const panels: AdminPanel[] = plugin.adminPanels ?? [
    { id: 'settings', title: plugin.title ?? plugin.name },
  ];
  return panels.map((panel) => ({
    id: panel.id,
    title: panel.title,
    description: panel.description ?? null,
    fields: panel.fields ? fields.filter((f) => panel.fields!.includes(f.key)) : fields,
  }));
}
