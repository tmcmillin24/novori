import { Ionicons } from "@expo/vector-icons";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useNovoriTheme } from "../context/theme-context";
import { bookDetailLayout } from "./book-detail-layout";
import BookCoverImage from "./BookCoverImage";
import type { CanonicalCoverInput } from "../lib/canonical-book-covers";
import { displayBookTitle } from "../lib/book-title";
type Props = {
  title?: string;
  subtitle?: string;
  authors?: string[];
  cover: CanonicalCoverInput;
  onBack: () => void;
  backLabel?: string;
  compact?: boolean;
  retryEdition?: () => void;
};
/** Same hero geometry in both resolving routes; no separate splash-sized cover. */
export default function BookDetailLoading({
  title,
  subtitle,
  authors = [],
  cover,
  onBack,
  backLabel = "Back",
  compact = false,
  retryEdition,
}: Props) {
  const { colors } = useNovoriTheme();
  const block = (width: number | string, height: number) => ({
    width: width as any,
    height,
    borderRadius: 8,
    backgroundColor: colors.elevated ?? colors.border,
  });
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={styles.topBar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Back to ${backLabel}`}
          onPress={onBack}
          style={styles.back}
        >
          <Ionicons name="chevron-back" size={25} color={colors.text} />
          <Text
            style={{
              fontFamily: "Inter_500Medium",
              fontSize: 15,
              color: colors.text,
            }}
          >
            {backLabel}
          </Text>
        </Pressable>
        <View
          style={styles.actions}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
        >
          {[0, 1, 2].map((key) => (
            <View
              key={key}
              style={[
                styles.circle,
                { backgroundColor: colors.surface, borderColor: colors.border },
              ]}
            />
          ))}
        </View>
      </View>
      <ScrollView contentInsetAdjustmentBehavior="never" automaticallyAdjustContentInsets={false} contentContainerStyle={bookDetailLayout.scrollContent}>
        <View style={compact ? bookDetailLayout.compactHero : bookDetailLayout.hero}>
          <BookCoverImage
            {...cover}
            resizeMode="cover"
            style={[
              compact ? bookDetailLayout.compactCover : bookDetailLayout.cover,
              { backgroundColor: colors.elevated ?? colors.surface },
            ]}
          />
          <View style={compact ? styles.compactCopy : styles.copy}>
            {title ? (
              <Text
                style={[
                  styles.title,
                  compact && bookDetailLayout.compactTitle,
                  { color: colors.text },
                ]}
              >
                {displayBookTitle(title)}
              </Text>
            ) : (
              <View
                style={[
                  block("70%", 32),
                  { alignSelf: "center", marginTop: 24 },
                ]}
              />
            )}
            {subtitle && !compact ? <Text style={[styles.subtitle, { color: colors.secondaryText }]}>{subtitle}</Text> : null}
            {authors.length ? (
              <Text
                style={[
                  styles.author,
                  compact && {
                    fontSize: 13,
                    lineHeight: 18,
                    marginTop: 8,
                    textAlign: "left",
                  },
                  { color: compact ? colors.secondaryText : colors.gold },
                ]}
              >
                {authors.join(", ")}
              </Text>
            ) : (
              <View
                style={[block(130, 16), { alignSelf: "center", marginTop: 10 }]}
              />
            )}
            {retryEdition ? (
              <View style={styles.retry}>
                <Text style={{ color: colors.mutedText }}>Couldn’t check the edition.</Text>
                <Pressable accessibilityRole="button" onPress={retryEdition} style={styles.back}>
                  <Text style={{ color: colors.gold }}>Try again</Text>
                </Pressable>
              </View>
            ) : (
              <View
                style={styles.progress}
                accessibilityRole="progressbar"
                accessibilityLabel="Loading book details"
              >
                <ActivityIndicator size="small" color={colors.gold} />
                <Text
                  style={{
                    fontFamily: "Inter_400Regular",
                    fontSize: 12,
                    color: colors.mutedText,
                  }}
                >
                  Loading book details…
                </Text>
              </View>
            )}
          </View>
        </View>
        <View
          style={styles.skeleton}
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
        >
          <View style={styles.row}>
            <View style={block("48%", 42)} />
            <View style={block("48%", 42)} />
          </View>
          <View style={block("60%", 24)} />
          <View style={styles.row}>
            {[0, 1, 2, 3].map((key) => (
              <View key={key} style={block("23%", 70)} />
            ))}
          </View>
          <View style={block("100%", 90)} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  topBar: bookDetailLayout.topBar,
  back: { flexDirection: "row", alignItems: "center", paddingVertical: 8, paddingRight: 10, alignSelf: 'flex-start' },
  actions: { flexDirection: "row", gap: 6 },
  circle: { width: 44, height: 44, borderRadius: 22, borderWidth: 1 },
  copy: { alignSelf: "stretch", alignItems: "center" },
  title: {
    fontFamily: "PlayfairDisplay_700Bold",
    ...bookDetailLayout.title,
  },
  subtitle: { ...bookDetailLayout.subtitle, fontFamily: "PlayfairDisplay_600SemiBold" },
  author: {
    fontFamily: "Inter_500Medium",
    fontSize: 15,
    textAlign: "center",
    marginTop: 10,
  },
  progress: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 14,
    minHeight: 24,
  },
  retry: { alignItems: "center", marginTop: 14 },
  skeleton: { marginTop: 18, gap: 20, opacity: 0.55 },
  row: { flexDirection: "row", justifyContent: "space-between" },
  compactCopy: { flex: 1, minWidth: 0, paddingTop: 5 },
});
