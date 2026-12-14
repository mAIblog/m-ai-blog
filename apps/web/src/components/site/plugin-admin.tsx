'use client';

import { useState, type FormEvent } from 'react';
import type { PluginInfo, SettingsField } from '@m-ai-blog/plugin-sdk';
import { adminCall, type Status } from './admin-api.ts';

type Values = Record<string, unknown>;

const listOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/** One input generated from a field of the plugin's settings schema. */
function Field(props: {
  field: SettingsField;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const { field, value, onChange } = props;
  const hint = field.description && <span className="muted small">{field.description}</span>;
  switch (field.type) {
    case 'boolean':
      return (
        <label className="check">
          <input
            type="checkbox"
            checked={value === true}
            onChange={(e) => onChange(e.target.checked)}
          />
          <span>
            {field.label} {hint}
          </span>
        </label>
      );
    case 'number':
      return (
        <label>
          <span>{field.label}</span>
          <input
            type="number"
            value={typeof value === 'number' ? value : ''}
            min={field.min}
            max={field.max}
            onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
          />
          {hint}
        </label>
      );
    case 'select':
      return (
        <label>
          <span>{field.label}</span>
          <select
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => onChange(e.target.value)}
          >
            {(field.options ?? []).map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
          {hint}
        </label>
      );
    case 'string-list':
      return (
        <label>
          <span>{field.label}</span>
          <textarea
            rows={4}
            value={listOf(value).join('\n')}
            onChange={(e) => onChange(e.target.value.split('\n'))}
          />
          {hint}
        </label>
      );
    case 'text':
      return (
        <label>
          <span>{field.label}</span>
          <textarea
            rows={4}
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => onChange(e.target.value)}
          />
          {hint}
        </label>
      );
    default:
      return (
        <label>
          <span>{field.label}</span>
          <input
            type="text"
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => onChange(e.target.value)}
          />
          {hint}
        </label>
      );
  }
}

/** Trims list entries (empty lines are an editing artifact, not a value). */
function normalize(info: PluginInfo, values: Values): Values {
  const result: Values = { ...values };
  for (const field of info.panels.flatMap((panel) => panel.fields)) {
    if (field.type === 'string-list') {
      result[field.key] = listOf(values[field.key])
        .map((line) => line.trim())
        .filter(Boolean);
    }
  }
  return result;
}

function PluginCard({ initial }: { initial: PluginInfo }) {
  const [info, setInfo] = useState(initial);
  const [values, setValues] = useState<Values>(initial.settings);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);

  const send = async (body: { enabled?: boolean; settings?: Values }, done: string) => {
    setBusy(true);
    try {
      const res = await adminCall<{ plugin: PluginInfo }>(
        `/api/instance/plugins/${encodeURIComponent(info.name)}`,
        { method: 'PUT', body: JSON.stringify(body) },
      );
      setInfo(res.plugin);
      setValues(res.plugin.settings);
      setStatus({ kind: 'ok', text: done });
    } catch (error) {
      setStatus({ kind: 'error', text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    void send({ settings: normalize(info, values) }, '設定を保存しました。');
  };

  const provides = [
    info.provides.hooks.length > 0 && `フック ${info.provides.hooks.length}`,
    info.provides.routes.length > 0 && `ルート ${info.provides.routes.length}`,
    info.provides.mcpTools.length > 0 && `MCP ツール ${info.provides.mcpTools.length}`,
    info.provides.markdown > 0 && 'Markdown 拡張',
    info.provides.migrations > 0 && '独自テーブル',
  ].filter(Boolean);

  return (
    <section className="admin-panel plugin-card">
      <h2 className="admin-panel-title">
        {info.title} <span className="muted small">v{info.version}</span>{' '}
        <span className={info.enabled ? 'badge badge-active' : 'badge'}>
          {info.enabled ? '有効' : '無効'}
        </span>
      </h2>
      {info.description && <p>{info.description}</p>}
      {provides.length > 0 && <p className="muted small">{provides.join(' ・ ')}</p>}
      <div className="actions">
        <button
          type="button"
          className={info.enabled ? 'button danger' : 'button primary'}
          disabled={busy}
          onClick={() =>
            void send(
              { enabled: !info.enabled },
              info.enabled ? '無効にしました。' : '有効にしました。',
            )
          }
        >
          {info.enabled ? '無効にする' : '有効にする'}
        </button>
      </div>
      {info.panels.length > 0 && (
        <form className="form" onSubmit={save}>
          {info.panels.map((panel) => (
            <fieldset key={panel.id} className="plugin-panel">
              <legend>{panel.title}</legend>
              {panel.description && <p className="muted small">{panel.description}</p>}
              {panel.fields.map((field) => (
                <Field
                  key={field.key}
                  field={field}
                  value={values[field.key]}
                  onChange={(value) => setValues((prev) => ({ ...prev, [field.key]: value }))}
                />
              ))}
            </fieldset>
          ))}
          <div className="actions">
            <button type="submit" className="button primary" disabled={busy}>
              設定を保存
            </button>
          </div>
        </form>
      )}
      {status && (
        <p className={status.kind === 'error' ? 'error' : 'notice'} role="status">
          {status.text}
        </p>
      )}
    </section>
  );
}

export function PluginAdmin({ plugins }: { plugins: PluginInfo[] }) {
  if (plugins.length === 0) {
    return (
      <p className="muted">
        このデプロイにはプラグインが組み込まれていません (<code>mai.config.ts</code>)。
      </p>
    );
  }
  return (
    <div className="admin-grid">
      {plugins.map((plugin) => (
        <PluginCard key={plugin.name} initial={plugin} />
      ))}
    </div>
  );
}
