import { NOVORI_TAB_BAR_HEIGHT } from './NovoriBottomBar';

// Keep the opening and settled book on the same screen coordinates.
export const bookDetailLayout = {
  topBar: {
    height: 52,
    paddingHorizontal: 14,
    paddingVertical: 4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  scrollContent: {
    paddingHorizontal: 20,
    paddingBottom: 60 + NOVORI_TAB_BAR_HEIGHT,
  },
  hero: { alignItems: 'center', paddingTop: 12 },
  cover: { width: 155, height: 232, borderRadius: 10 },
  title: { fontSize: 30, lineHeight: 37, textAlign: 'center', marginTop: 24 },
  subtitle: { fontSize: 17, textAlign: 'center', marginTop: 5 },
  compactHero: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 16,
    paddingTop: 6,
    paddingBottom: 8,
  },
  compactCover: { width: 108, height: 162, borderRadius: 12 },
  compactTitle: { fontSize: 27, lineHeight: 32, marginTop: 0, textAlign: 'left' },
} as const;
