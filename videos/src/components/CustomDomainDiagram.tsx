import type { CSSProperties, ReactNode } from 'react';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import {
  FRAME,
  HIGHLIGHT,
  INK,
  INK_SOFT,
  MONO_FONT,
  PAPER,
  PAPER_DEEP,
  TERMINAL_BG,
  TEXT_FONT,
} from '../theme.ts';

const DOMAIN = 'blog.example.com';
const CRUMBS = ['Workers & Pages', 'm-ai-blog', 'Settings', 'Domains & Routes'];
const DEPLOY = 'pnpm --filter @m-ai-blog/web exec wrangler deploy';

/** Animation timing as fractions of the segment, so the diagram follows the narration's length. */
const T = {
  crumbs: [0.03, 0.09, 0.15, 0.21],
  add: 0.27,
  typing: [0.33, 0.47],
  active: 0.52,
  config: 0.58,
  replace: 0.66,
  deploy: [0.76, 0.92],
} as const;

const ease = {
  extrapolateLeft: 'clamp',
  extrapolateRight: 'clamp',
  easing: Easing.out(Easing.cubic),
} as const;

function Card({
  title,
  dark,
  style,
  children,
}: {
  title: string;
  dark?: boolean;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div
      style={{
        position: 'absolute',
        borderRadius: FRAME.radius,
        overflow: 'hidden',
        backgroundColor: dark ? TERMINAL_BG : '#fbfbfa',
        boxShadow: '0 24px 60px rgba(43,45,49,0.22), 0 0 0 1px rgba(43,45,49,0.12)',
        ...style,
      }}
    >
      <div
        style={{
          height: 56,
          display: 'flex',
          alignItems: 'center',
          padding: '0 28px',
          gap: 12,
          fontFamily: TEXT_FONT,
          fontSize: 24,
          fontWeight: 600,
          color: dark ? '#c7c9ce' : INK_SOFT,
          backgroundColor: dark ? '#2a2b2f' : PAPER_DEEP,
        }}
      >
        {title}
      </div>
      {children}
    </div>
  );
}

/**
 * Setting a custom domain, drawn as a simplified diagram (not a copy of the Cloudflare dashboard):
 * the dashboard path and the "Custom domain" form on the left, the auth base URL change and the
 * redeploy on the right.
 */
export function CustomDomainDiagram({ durationInFrames }: { durationInFrames: number }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const at = (fraction: number) => fraction * durationInFrames;
  const show = (fraction: number) =>
    interpolate(frame, [at(fraction), at(fraction) + 10], [0, 1], ease);
  const typed = (text: string, [from, to]: readonly [number, number]) =>
    text.slice(0, Math.round(interpolate(frame, [at(from), at(to)], [0, text.length], ease)));
  const cursorOn = Math.floor(frame / (fps / 2)) % 2 === 0;

  const typing = typed(DOMAIN, T.typing);
  const active = show(T.active);
  const replace = show(T.replace);
  const deploy = typed(DEPLOY, T.deploy);
  const pulse = 1 + 0.06 * Math.sin(Math.max(0, frame - at(T.add)) / 3) * (1 - show(T.typing[0]));

  return (
    <AbsoluteFill style={{ backgroundColor: PAPER }}>
      <Card
        title="Cloudflare ダッシュボード (簡略図)"
        style={{ left: FRAME.x, top: FRAME.y + 40, width: 900, height: 780 }}
      >
        <div style={{ padding: '36px 40px', fontFamily: TEXT_FONT, color: INK }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
            {CRUMBS.map((crumb, i) => (
              <div
                key={crumb}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 14,
                  opacity: show(T.crumbs[i]!),
                }}
              >
                {i > 0 && <span style={{ color: INK_SOFT, fontSize: 30 }}>›</span>}
                <span
                  style={{
                    fontSize: 30,
                    fontWeight: 600,
                    padding: '6px 16px',
                    borderRadius: 10,
                    backgroundColor: i === CRUMBS.length - 1 ? HIGHLIGHT : PAPER_DEEP,
                  }}
                >
                  {crumb}
                </span>
              </div>
            ))}
          </div>

          <div
            style={{
              marginTop: 48,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              opacity: show(T.add),
            }}
          >
            <span style={{ fontSize: 32, fontWeight: 700 }}>Domains & Routes</span>
            <span
              style={{
                fontSize: 28,
                fontWeight: 700,
                padding: '10px 24px',
                borderRadius: 10,
                color: PAPER,
                backgroundColor: INK,
                transform: `scale(${pulse})`,
              }}
            >
              + Add
            </span>
          </div>

          <div
            style={{
              marginTop: 32,
              padding: 32,
              borderRadius: 14,
              border: `3px solid ${HIGHLIGHT}`,
              backgroundColor: '#fff',
              opacity: show(T.typing[0] - 0.03),
              transform: `translateY(${(1 - show(T.typing[0] - 0.03)) * 20}px)`,
            }}
          >
            <div style={{ fontSize: 28, fontWeight: 700 }}>Custom domain</div>
            <div
              style={{
                marginTop: 18,
                padding: '14px 20px',
                borderRadius: 10,
                border: '2px solid rgba(43,45,49,0.25)',
                fontFamily: MONO_FONT,
                fontSize: 32,
                minHeight: 44,
              }}
            >
              {typing}
              {frame < at(T.active) && cursorOn && <span style={{ color: INK_SOFT }}>▏</span>}
            </div>
            <div
              style={{
                marginTop: 24,
                display: 'flex',
                alignItems: 'center',
                gap: 16,
                opacity: active,
              }}
            >
              <span
                style={{
                  fontSize: 26,
                  fontWeight: 700,
                  padding: '6px 18px',
                  borderRadius: 999,
                  color: '#2f6b3a',
                  border: '2px solid currentcolor',
                }}
              >
                ✓ Active
              </span>
              <span style={{ fontSize: 26, color: INK_SOFT }}>
                DNS レコードと証明書は自動で用意されます
              </span>
            </div>
          </div>
        </div>
      </Card>

      <Card
        title="apps/web/wrangler.jsonc"
        dark
        style={{
          left: FRAME.x + 940,
          top: FRAME.y + 40,
          width: 596,
          height: 780,
          opacity: show(T.config),
          transform: `translateX(${(1 - show(T.config)) * 30}px)`,
        }}
      >
        <div
          style={{
            padding: '32px 32px',
            fontFamily: MONO_FONT,
            fontSize: 24,
            lineHeight: 1.6,
            color: '#c7c9ce',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-all',
          }}
        >
          <div style={{ color: '#8c9099' }}>{'// 認証のベース URL'}</div>
          <div>{'"vars": {'}</div>
          <div style={{ paddingLeft: 28 }}>
            <div>{'"BETTER_AUTH_URL":'}</div>
            <div
              style={{
                textDecoration: replace > 0.5 ? 'line-through' : 'none',
                color: replace > 0.5 ? '#8c9099' : '#c7c9ce',
              }}
            >
              {'  "https://m-ai-blog.<you>.workers.dev"'}
            </div>
            <div
              style={{
                opacity: replace,
                color: '#f1f0ec',
                backgroundColor: `rgba(242,181,68,${0.22 * replace})`,
                borderRadius: 6,
              }}
            >
              {`  "https://${DOMAIN}"`}
            </div>
          </div>
          <div>{'}'}</div>
          <div style={{ marginTop: 40, opacity: show(T.deploy[0] - 0.02) }}>
            <span style={{ color: '#9fd39b' }}>$ </span>
            <span style={{ color: '#f1f0ec' }}>{deploy}</span>
            {frame >= at(T.deploy[0]) && cursorOn && <span>▏</span>}
          </div>
        </div>
      </Card>
    </AbsoluteFill>
  );
}
