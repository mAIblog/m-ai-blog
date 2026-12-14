'use client';

import { useState } from 'react';
import { followCall } from './follow-api.ts';

interface Props {
  blogId: string;
  /** Where to send signed-out visitors back to after login. */
  returnTo: string;
  signedIn: boolean;
  following: boolean;
  followId: string | null;
  followerCount: number;
}

export function FollowButton(props: Props) {
  const [followId, setFollowId] = useState(props.following ? props.followId : null);
  const [count, setCount] = useState(props.followerCount);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      if (followId) {
        await followCall(`/api/follows/${followId}`, { method: 'DELETE' });
        setFollowId(null);
        setCount((n) => Math.max(0, n - 1));
      } else {
        const res = await followCall<{ follow: { id: string } }>('/api/follows', {
          method: 'POST',
          body: JSON.stringify({ blogId: props.blogId }),
        });
        setFollowId(res.follow.id);
        setCount((n) => n + 1);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="follow">
      {props.signedIn ? (
        <button
          type="button"
          className={followId ? 'button' : 'button primary'}
          aria-pressed={followId !== null}
          disabled={busy}
          onClick={toggle}
        >
          {followId ? 'フォロー中' : 'フォロー'}
        </button>
      ) : (
        <a className="button primary" href={`/login?next=${encodeURIComponent(props.returnTo)}`}>
          フォロー
        </a>
      )}
      <span className="follow-count muted small">フォロワー {count}</span>
      {error && (
        <span className="error small" role="status">
          {error}
        </span>
      )}
    </div>
  );
}
