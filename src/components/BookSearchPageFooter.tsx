import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';
import { useNovoriTheme } from '../context/theme-context';

export default function BookSearchPageFooter({ hasMore, loadingMore, pageError, loadMore }: {
  hasMore: boolean;
  loadingMore: boolean;
  pageError: boolean;
  loadMore: () => void;
}) {
  const { colors } = useNovoriTheme();
  if (!hasMore) return null;
  return <Pressable accessibilityRole="button" accessibilityState={{ busy: loadingMore, disabled: loadingMore }}
    disabled={loadingMore} onPress={loadMore} style={styles.button}>
    {loadingMore ? <ActivityIndicator color={colors.gold} accessibilityLabel="Loading more books"/> :
      <Text style={[styles.label, { color: colors.gold }]}>{pageError ? 'Retry loading more books' : 'Load more books'}</Text>}
  </Pressable>;
}

const styles = StyleSheet.create({
  button: { minHeight: 48, justifyContent: 'center', alignItems: 'center', paddingVertical: 8 },
  label: { fontFamily: 'Inter_600SemiBold', fontSize: 13 },
});
