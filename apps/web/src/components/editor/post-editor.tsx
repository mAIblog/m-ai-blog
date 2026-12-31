'use client';

import {
  useEffect,
  useReducer,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import { api, errorMessage, isApiError } from './api.ts';
import { initialSaveState, saveLabel, saveReducer, shouldAutosave } from './autosave.ts';
import { DeletePostPanel } from './delete-post-panel.tsx';
import { DiffView } from './diff-view.tsx';
import { buildFrontmatter, parseTopics, readFrontmatter, slugError } from './frontmatter.ts';
import { MarkdownPreview } from './markdown-preview.tsx';
import {
  applyToolbarAction,
  imageMarkdown,
  insertBlock,
  uploadPlaceholder,
  type TextState,
  type ToolbarAction,
} from './markdown-actions.ts';
import { APPROVER_ROLES, usePostData, type PostData } from './post-data.ts';
import { PostNav } from './post-nav.tsx';
import { PreviewLinkButton } from './preview-link.tsx';
import { SuggestionsPanel, type AcceptedSuggestion } from './suggestions-panel.tsx';
import { RevisionDisplayForm } from './revision-display-form.tsx';
import type { AssetJson, PostJson, PostWithRevisionJson, RevisionJson } from './types.ts';
import { AuthorKindBadge, Dialog, ErrorText } from './ui.tsx';

const AUTOSAVE_DELAY_MS = 1500;
const RETRY_DELAY_MS = 5000;

const TOOLBAR: Array<{ action: ToolbarAction; label: string; title: string }> = [
  { action: 'heading', label: 'H', title: '見出し (## → ### → なし)' },
  { action: 'bold', label: 'B', title: '強調' },
  { action: 'link', label: 'リンク', title: 'リンク' },
  { action: 'code', label: '</>', title: 'コード' },
  { action: 'message', label: 'message', title: ':::message' },
  { action: 'details', label: 'details', title: ':::details' },
];

const timeFormat = new Intl.DateTimeFormat('ja-JP', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

interface Fields {
  title: string;
  emoji: string;
  topicsText: string;
  toc: boolean;
  slug: string;
  body: string;
}

const fieldsOf = (revision: PostWithRevisionJson['revision'], post: PostJson): Fields => {
  const fm = readFrontmatter(revision.frontmatterJson);
  return {
    title: revision.title,
    emoji: fm.emoji,
    topicsText: fm.topics.join(', '),
    toc: fm.toc,
    slug: post.slug,
    body: revision.bodyMd,
  };
};

function EditorForm({ initial }: { initial: PostData }) {
  const [post, setPost] = useState(initial.post);
  const [fields, setFields] = useState<Fields>(() => fieldsOf(initial.revision, initial.post));
  const [view, setView] = useState<'split' | 'edit' | 'preview'>('split');
  const [save, dispatch] = useReducer(saveReducer, undefined, () =>
    initialSaveState(new Date(initial.revision.createdAt)),
  );
  const [conflict, setConflict] = useState<PostWithRevisionJson | null>(null);
  const [slugMessage, setSlugMessage] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  // The loaded revision when an agent wrote it or it applied an agent suggestion.
  const [aiRevision, setAiRevision] = useState<RevisionJson | null>(() =>
    initial.revision.authorKind === 'agent' || initial.revision.agentClientId
      ? initial.revision
      : null,
  );

  const baseRef = useRef(initial.revision.id);
  const restRef = useRef(readFrontmatter(initial.revision.frontmatterJson).rest);
  const rejectedSlugRef = useRef<string | null>(null);
  const savingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const latest = useRef({ fields, post });
  useEffect(() => {
    latest.current = { fields, post };
  });

  const update = (patch: Partial<Fields> | ((prev: Fields) => Partial<Fields>)) => {
    setFields((prev) => ({ ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) }));
    dispatch({ type: 'edit' });
  };

  const buildPayload = (): Record<string, unknown> => {
    const { fields: f, post: p } = latest.current;
    const frontmatter = buildFrontmatter(
      { emoji: f.emoji, topics: parseTopics(f.topicsText), toc: f.toc },
      restRef.current,
    );
    const payload: Record<string, unknown> = {
      baseRevisionId: baseRef.current,
      bodyMd: f.body,
      frontmatter: Object.keys(frontmatter).length > 0 ? frontmatter : null,
    };
    if (f.title.trim()) payload.title = f.title.trim();
    if (f.slug !== p.slug && f.slug !== rejectedSlugRef.current) {
      const invalid = slugError(f.slug);
      if (invalid) setSlugMessage(invalid);
      else payload.slug = f.slug;
    }
    return payload;
  };

  const saveNow = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    dispatch({ type: 'save_start' });
    const payload = buildPayload();
    try {
      const result = await api<PostWithRevisionJson & { created: boolean }>(
        `/api/posts/${post.id}`,
        { method: 'PATCH', json: payload },
      );
      baseRef.current = result.revision.id;
      setPost(result.post);
      if (payload.slug !== undefined) setSlugMessage(null);
      if (result.created) setAiRevision(null);
      dispatch({ type: 'save_success', at: new Date() });
    } catch (e) {
      if (isApiError(e) && e.status === 409 && e.reason === 'stale_base') {
        try {
          setConflict(await api<PostWithRevisionJson>(`/api/posts/${post.id}`));
          dispatch({ type: 'conflict' });
        } catch (inner) {
          dispatch({ type: 'save_error', message: errorMessage(inner) });
        }
      } else if (
        isApiError(e) &&
        (e.reason === 'slug_taken' || e.reason === 'slug_locked' || e.reason === 'slug_reserved')
      ) {
        rejectedSlugRef.current = typeof payload.slug === 'string' ? payload.slug : null;
        setSlugMessage(
          e.reason === 'slug_taken'
            ? 'この slug はすでに使われています'
            : e.reason === 'slug_reserved'
              ? 'この slug はページの URL と重なるため使えません'
              : '公開済みの記事の slug は変更できません',
        );
        dispatch({ type: 'save_error', message: 'slug を保存できませんでした' });
      } else {
        dispatch({ type: 'save_error', message: errorMessage(e) });
      }
    } finally {
      savingRef.current = false;
    }
  };
  const saveRef = useRef(saveNow);
  useEffect(() => {
    saveRef.current = saveNow;
  });

  // Editing a post under review or scheduled moves it back to draft, so only autosave
  // drafts and published posts (their public version stays until the next approval).
  const autosave = post.status === 'draft' || post.status === 'published';

  useEffect(() => {
    if (!autosave || uploading > 0 || !shouldAutosave(save)) return;
    const timer = setTimeout(
      () => void saveRef.current(),
      save.status === 'error' ? RETRY_DELAY_MS : AUTOSAVE_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [save, autosave, uploading]);

  useEffect(() => {
    if (save.editVersion <= save.savedVersion) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [save.editVersion, save.savedVersion]);

  const manualSave = () => {
    if (
      !autosave &&
      !window.confirm(
        'この記事はレビュー中または公開予約中です。保存すると下書きに戻り、承認は無効になります。保存しますか?',
      )
    ) {
      return;
    }
    void saveNow();
  };

  const applyText = (next: TextState) => {
    update({ body: next.value });
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(next.start, next.end);
    });
  };

  const currentText = (): TextState => {
    const textarea = textareaRef.current;
    const value = latest.current.fields.body;
    return textarea
      ? { value: textarea.value, start: textarea.selectionStart, end: textarea.selectionEnd }
      : { value, start: value.length, end: value.length };
  };

  const uploadFiles = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith('image/'));
    if (images.length === 0) {
      if (files.length > 0) setUploadError('画像ファイルのみアップロードできます');
      return;
    }
    setUploadError(null);
    for (const file of images) {
      const placeholder = uploadPlaceholder(crypto.randomUUID().slice(0, 8), file.name || 'image');
      applyText(insertBlock(currentText(), placeholder));
      setUploading((n) => n + 1);
      try {
        const form = new FormData();
        form.set('blogId', post.blogId);
        form.set('file', file);
        const { asset } = await api<{ asset: AssetJson }>('/api/assets', {
          method: 'POST',
          body: form,
        });
        update((prev) => ({
          body: prev.body.replace(placeholder, imageMarkdown(asset.url, file.name || null)),
        }));
      } catch (e) {
        update((prev) => ({
          body: prev.body.replace(`${placeholder}\n`, '').replace(placeholder, ''),
        }));
        setUploadError(`${file.name}: ${errorMessage(e)}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    setDragging(false);
    if (event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    void uploadFiles([...event.dataTransfer.files]);
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files].filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) return;
    event.preventDefault();
    void uploadFiles(files);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 's') {
      event.preventDefault();
      manualSave();
    }
  };

  const resolveWithServer = () => {
    if (!conflict) return;
    baseRef.current = conflict.revision.id;
    restRef.current = readFrontmatter(conflict.revision.frontmatterJson).rest;
    setPost(conflict.post);
    setFields(fieldsOf(conflict.revision, conflict.post));
    setConflict(null);
    dispatch({ type: 'reset', at: new Date(conflict.revision.createdAt) });
  };

  const loadAccepted = (result: AcceptedSuggestion) => {
    baseRef.current = result.revision.id;
    restRef.current = readFrontmatter(result.revision.frontmatterJson).rest;
    setPost(result.post);
    setFields(fieldsOf(result.revision, result.post));
    setAiRevision(result.revision);
    dispatch({ type: 'reset', at: new Date(result.revision.createdAt) });
  };

  const resolveWithMine = () => {
    if (!conflict) return;
    baseRef.current = conflict.revision.id;
    setPost(conflict.post);
    setConflict(null);
    dispatch({ type: 'reset', at: null });
    dispatch({ type: 'edit' });
    void saveNow();
  };

  const canApprove = initial.role !== null && APPROVER_ROLES.has(initial.role);
  const slugLocked = Boolean(post.publishedRevisionId || post.publishedAt);

  return (
    <div className="dash-form" onKeyDown={onKeyDown}>
      <PostNav post={post} current="edit" handle={initial.actor.handle} />

      {!autosave && (
        <p className="dash-notice">
          この記事は{post.status === 'scheduled' ? '公開予約中' : '承認待ち'}
          です。自動保存は止めています。保存すると下書きに戻り、承認は無効になります。
        </p>
      )}

      <div className="editor-meta">
        <label className="dash-field">
          絵文字
          <input
            className="editor-emoji"
            value={fields.emoji}
            maxLength={8}
            onChange={(e) => update({ emoji: e.target.value })}
            aria-label="絵文字"
          />
        </label>
        <label className="dash-field">
          タイトル
          <input
            className="editor-title"
            value={fields.title}
            maxLength={200}
            onChange={(e) => update({ title: e.target.value })}
            placeholder="記事のタイトル"
          />
        </label>
      </div>
      <div className="editor-meta-sub">
        <label className="dash-field">
          トピック (カンマ区切り、最大 5 つ)
          <input
            value={fields.topicsText}
            onChange={(e) => update({ topicsText: e.target.value })}
            placeholder="react, cloudflare"
          />
        </label>
        <label className="dash-field">
          slug {slugLocked && '(公開済みのため変更不可)'}
          <input
            value={fields.slug}
            disabled={slugLocked}
            onChange={(e) => {
              rejectedSlugRef.current = null;
              setSlugMessage(null);
              update({ slug: e.target.value });
            }}
          />
        </label>
      </div>
      <ErrorText error={slugMessage} />
      <label className="dash-check">
        <input
          type="checkbox"
          checked={fields.toc}
          onChange={(e) => update({ toc: e.target.checked })}
        />
        <span>
          目次を表示する
          <span className="dash-small dash-muted"> (見出しが 2 つ以上あるときに表示されます)</span>
        </span>
      </label>

      <div className="dash-row" style={{ justifyContent: 'space-between' }}>
        <span className="editor-status" data-status={save.status} aria-live="polite">
          {uploading > 0 ? `画像をアップロード中 (${uploading})… ` : ''}
          {saveLabel(save, (d) => timeFormat.format(d))}
        </span>
        <div className="dash-row">
          <div className="dash-tabs" role="tablist" aria-label="表示">
            {(['edit', 'split', 'preview'] as const).map((v) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={view === v}
                onClick={() => setView(v)}
              >
                {v === 'edit' ? '編集' : v === 'split' ? '並べて表示' : 'プレビュー'}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="dash-primary"
            onClick={manualSave}
            disabled={save.status === 'saving' || save.status === 'conflict'}
          >
            保存
          </button>
        </div>
      </div>
      <ErrorText error={uploadError} />
      {aiRevision && (
        <p className="dash-notice dash-small">
          <AuthorKindBadge kind="agent" clientId={aiRevision.agentClientId} /> 表示中のリビジョン (r
          {aiRevision.number}) は
          {aiRevision.authorKind === 'agent'
            ? ' AI エージェントが書きました。'
            : ' AI エージェントの提案を採用して作られました。'}
          公開ページでは AI 関与として表示されます (ブログの設定による)。
        </p>
      )}

      <div className="editor-split" data-view={view}>
        <div
          className="editor-pane"
          data-dragging={dragging}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              setDragging(true);
            }
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <div className="editor-toolbar" role="toolbar" aria-label="書式">
            {TOOLBAR.map(({ action, label, title }) => (
              <button
                key={action}
                type="button"
                title={title}
                onClick={() => applyText(applyToolbarAction(currentText(), action))}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              title="画像をアップロード"
              onClick={() => fileInputRef.current?.click()}
            >
              画像
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                void uploadFiles(files);
              }}
            />
          </div>
          <textarea
            ref={textareaRef}
            className="editor-textarea"
            value={fields.body}
            onChange={(e) => update({ body: e.target.value })}
            onPaste={onPaste}
            placeholder="Markdown で書く (画像はドラッグ&ドロップ / ペーストでアップロード)"
            aria-label="本文"
            spellCheck={false}
          />
        </div>
        <div className="editor-preview" aria-label="プレビュー">
          {view !== 'edit' && <MarkdownPreview source={fields.body} toc={fields.toc} />}
        </div>
      </div>

      <SuggestionsPanel
        postId={post.id}
        body={fields.body}
        dirty={save.editVersion > save.savedVersion || save.status === 'saving'}
        onAccepted={loadAccepted}
      />

      <details className="dash-panel">
        <summary>共有用プレビュー</summary>
        <p className="dash-muted dash-small">
          ログインしていない人にも、保存済みの最新リビジョンを期限付きで見せられます。
        </p>
        <PreviewLinkButton postId={post.id} disabled={save.editVersion > save.savedVersion} />
      </details>

      <details className="dash-panel">
        <summary>この記事の設定</summary>
        <RevisionDisplayForm
          target={{ kind: 'post', postId: post.id, blogId: post.blogId }}
          canEdit={canApprove}
        />
      </details>

      <DeletePostPanel post={post} title={fields.title || '(無題)'} canApprove={canApprove} />

      <Dialog
        open={conflict !== null}
        onClose={() => undefined}
        dismissible={false}
        title="他の編集と競合しました"
      >
        {conflict && (
          <>
            <p className="dash-small">
              この記事は別の場所 (別のタブ、他のメンバー、AI エージェントなど) で更新されています。
              サーバーの最新リビジョン (r{conflict.revision.number}) とあなたの編集内容の差分です。
            </p>
            <DiffView
              before={conflict.revision.bodyMd}
              after={fields.body}
              beforeLabel={`サーバー r${conflict.revision.number}`}
              afterLabel="あなたの編集"
            />
            <div className="dash-row">
              <button type="button" onClick={resolveWithServer}>
                サーバーのリビジョンを読み込む (自分の変更を破棄)
              </button>
              <button type="button" className="dash-primary" onClick={resolveWithMine}>
                自分の内容で上書き保存 (新しいリビジョンとして)
              </button>
            </div>
          </>
        )}
      </Dialog>
    </div>
  );
}

export function PostEditor({ postId }: { postId: string }) {
  const data = usePostData(postId);
  if (!data.data) {
    return data.error ? (
      <ErrorText error={data.error} />
    ) : (
      <p className="dash-muted">読み込み中…</p>
    );
  }
  return <EditorForm key={data.data.post.id} initial={data.data} />;
}
