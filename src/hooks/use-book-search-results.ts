import { useEffect, useRef, useState } from 'react';
import { BOOK_SEARCH_PAGE_SIZE, hasMoreBookSearchResults, mergeBookSearchPages, searchNovoriBooks, type GoogleBookSearchItem } from '../lib/book-search';
import { resolveSearchSeriesSelection } from '../lib/series-book-selection';

type ChooseResult = (book: GoogleBookSearchItem) => void | Promise<void>;

type SearchState = {
  term: string;
  mode?: 'author';
  results: GoogleBookSearchItem[];
  busy: boolean;
  error: string;
  hasMore: boolean;
  loadingMore: boolean;
  pageError: boolean;
  selectingBookId: string | null;
  selectionError: string;
};

export function useBookSearchResults(visible: boolean, query: string, mode?: 'author') {
  const term = query.normalize('NFKC').trim().replace(/\s+/g, ' ');
  const enabled = visible && term.length >= 2;
  const [state, setState] = useState<SearchState | null>(null);
  const actions = useRef<{
    submit: () => void;
    loadMore: () => void;
    select: (book: GoogleBookSearchItem, choose: ChooseResult) => void;
  } | null>(null);

  useEffect(() => {
    if (!enabled) {
      setState(null);
      return;
    }
    let active = true;
    let started = false;
    let nextIndex = BOOK_SEARCH_PAGE_SIZE;
    let view: SearchState = {
      term, mode, results: [], busy: true, error: '', hasMore: false, loadingMore: false, pageError: false,
      selectingBookId: null, selectionError: '',
    };
    const update = (patch: Partial<SearchState>) => {
      if (!active) return;
      view = { ...view, ...patch };
      setState(view);
    };
    setState(view);

    async function run() {
      if (!active || started) return;
      started = true;
      update({ busy: true, error: '' });
      try {
        const results = await searchNovoriBooks(term, 0, { mode, onProgress: rows => {
          if (rows.length) update({ results: rows, busy: false });
        }});
        update({
          results: results.length ? results : view.results,
          busy: false,
          hasMore: hasMoreBookSearchResults(term, nextIndex, mode),
        });
      } catch {
        started = false;
        update({ busy: false, error: view.results.length ? '' : 'Could not search books. Please try again.' });
      }
    }

    async function loadMore() {
      if (!active || !view.hasMore || view.loadingMore) return;
      update({ loadingMore: true, pageError: false });
      try {
        const next = await searchNovoriBooks(term, nextIndex, { mode });
        if (!active) return;
        nextIndex += BOOK_SEARCH_PAGE_SIZE;
        update({
          results: mergeBookSearchPages(view.results, next, term, mode),
          hasMore: hasMoreBookSearchResults(term, nextIndex, mode),
        });
      } catch {
        update({ pageError: true });
      } finally {
        update({ loadingMore: false });
      }
    }

    async function select(book: GoogleBookSearchItem, choose: ChooseResult) {
      if (!active || view.selectingBookId) return;
      if (!book.novoriWork?.series && !book.novoriSearch) {
        void choose(book);
        return;
      }

      update({ selectingBookId: book.id, selectionError: '' });
      try {
        const edition = await resolveSearchSeriesSelection(book);
        if (!active) return;
        update({ results: view.results.map(row => row.id === book.id ? edition : row) });
        void choose(edition);
      } catch {
        update({ selectionError: 'Could not verify this series edition. Tap the book to try again.' });
      } finally {
        update({ selectingBookId: null });
      }
    }

    const timer = setTimeout(() => void run(), mode === 'author' ? 0 : 240);
    actions.current = {
      submit: () => { clearTimeout(timer); void run(); },
      loadMore: () => void loadMore(),
      select: (book, choose) => void select(book, choose),
    };
    return () => { active = false; clearTimeout(timer); actions.current = null; };
  }, [enabled, mode, term]);

  const current = enabled && state?.term === term && state.mode === mode ? state : null;
  return {
    results: current?.results ?? [],
    busy: current?.busy ?? enabled,
    error: current?.error ?? '',
    submit: () => actions.current?.submit(),
    selectResult: (book: GoogleBookSearchItem, choose: ChooseResult) => actions.current?.select(book, choose),
    selectingBookId: current?.selectingBookId ?? null,
    selectionError: current?.selectionError ?? '',
    pagination: {
      hasMore: current?.hasMore ?? false,
      loadingMore: current?.loadingMore ?? false,
      pageError: current?.pageError ?? false,
      loadMore: () => actions.current?.loadMore(),
    },
  };
}
