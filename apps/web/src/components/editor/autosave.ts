export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';

/**
 * Autosave bookkeeping. Edits bump editVersion; a save remembers the version it sent so
 * edits made while a request is in flight stay dirty after it succeeds.
 */
export interface SaveState {
  status: SaveStatus;
  editVersion: number;
  savingVersion: number | null;
  savedVersion: number;
  lastSavedAt: Date | null;
  error: string | null;
}

export type SaveEvent =
  | { type: 'edit' }
  | { type: 'save_start' }
  | { type: 'save_success'; at: Date }
  | { type: 'save_error'; message: string }
  | { type: 'conflict' }
  | { type: 'reset'; at: Date | null };

export const initialSaveState = (at: Date | null = null): SaveState => ({
  status: 'saved',
  editVersion: 0,
  savingVersion: null,
  savedVersion: 0,
  lastSavedAt: at,
  error: null,
});

export function saveReducer(state: SaveState, event: SaveEvent): SaveState {
  switch (event.type) {
    case 'edit': {
      const editVersion = state.editVersion + 1;
      const status =
        state.status === 'saving' || state.status === 'conflict' ? state.status : 'dirty';
      return { ...state, editVersion, status };
    }
    case 'save_start':
      return { ...state, status: 'saving', savingVersion: state.editVersion, error: null };
    case 'save_success': {
      const savedVersion = state.savingVersion ?? state.editVersion;
      return {
        ...state,
        savedVersion,
        savingVersion: null,
        lastSavedAt: event.at,
        status: savedVersion < state.editVersion ? 'dirty' : 'saved',
      };
    }
    case 'save_error':
      return { ...state, status: 'error', savingVersion: null, error: event.message };
    case 'conflict':
      return { ...state, status: 'conflict', savingVersion: null };
    case 'reset':
      return {
        ...initialSaveState(event.at),
        editVersion: state.editVersion,
        savedVersion: state.editVersion,
      };
  }
}

/** Autosave should fire only for pending edits and never while a conflict is open. */
export const shouldAutosave = (state: SaveState): boolean =>
  (state.status === 'dirty' || state.status === 'error') &&
  state.savingVersion === null &&
  state.editVersion > state.savedVersion;

export function saveLabel(state: SaveState, formatTime: (d: Date) => string): string {
  switch (state.status) {
    case 'saving':
      return '保存中…';
    case 'dirty':
      return '未保存の変更があります';
    case 'error':
      return `保存に失敗しました: ${state.error ?? ''}`;
    case 'conflict':
      return '他の編集と競合しています';
    case 'saved':
      return state.lastSavedAt ? `保存済み (${formatTime(state.lastSavedAt)})` : '保存済み';
  }
}
