import { useBrowsingNavigationScroll } from '../../components/BrowsingNavigation';
import BookSearchRatings from '../../components/BookSearchRatings';
import BookSearchPageFooter from '../../components/BookSearchPageFooter';
import { searchResultOpening, searchSeriesOpening } from '../../lib/discover-book-opening';
import { useBookSearchResults } from '../../hooks/use-book-search-results';
import { displayBookTitle } from '../../lib/book-title';
import { SafeAreaView } from 'react-native-safe-area-context';
import BookCoverImage from '../../components/BookCoverImage';
import { Ionicons } from '@expo/vector-icons';
import {
  useLocalSearchParams,
  useRouter,
} from 'expo-router';
import {
  useMemo,
  useState,
} from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';

import { NovoriColors } from '../../constants/novori-theme';
import { useNovoriTheme } from '../../context/theme-context';
import {
  AuthorBookResult,
  authorBookResults,
  getNovoriSearchBookCover,
  getNovoriSearchBookIsbn,
  compareAuthorBookPopularity,
} from '../../lib/book-search';

export default function AuthorScreen() {
  const browsingScroll = useBrowsingNavigationScroll();
  const {
    colors,
  } =
    useNovoriTheme();

  const styles =
    createStyles(
      colors
    );

  const router =
    useRouter();

  const {
    name,
    currentBookId,
    currentTitle,
  } =
    useLocalSearchParams<{
      name: string;
      currentBookId?: string;
      currentTitle?: string;
    }>();

  const authorName =
    useMemo(
      () =>
        Array.isArray(
          name
        )
          ? name[0] ??
            ''
          : name ??
            '',
      [name]
    );

  const { results, busy: loading, error, submit, pagination } = useBookSearchResults(true, authorName, 'author');
  const books = useMemo(() => authorBookResults(results, {
    excludeGoogleBookId: currentBookId,
    excludeTitle: currentTitle,
  }), [results, currentBookId, currentTitle]);

  const [
    sortMode,
    setSortMode,
  ] =
    useState<
      'popularity' |
      'newest'
    >(
      'popularity'
    );

  const sortedBooks =
    useMemo(
      () => {
        const sorted =
          [
            ...books,
          ];

        if (
          sortMode ===
          'popularity'
        ) {
          return sorted;
        }

        return sorted.sort(
          (
            a,
            b
          ) => {
            const aDate =
              new Date(
                a.book
                  .volumeInfo
                  .publishedDate ??
                '0000-01-01'
              ).getTime();

            const bDate =
              new Date(
                b.book
                  .volumeInfo
                  .publishedDate ??
                '0000-01-01'
              ).getTime();

            if (
              bDate !==
              aDate
            ) {
              return (
                bDate -
                aDate
              );
            }

            return compareAuthorBookPopularity(a, b);
          }
        );
      },
      [
        books,
        sortMode,
      ]
    );

  function openBook(result: AuthorBookResult) {
    const { book, rating, ratingsCount } = result;
    const coverUrl = book.novoriWork?.series && !book.novoriWork.resolvedSeriesEdition ? null : getNovoriSearchBookCover(book);
    const isbn = getNovoriSearchBookIsbn(book);
    router.push({
      pathname: '/book/[id]',
      params: {
        id: book.id,
        ...searchSeriesOpening(book.novoriWork?.series),
        ...(book.novoriSearch ? searchResultOpening(book) : {}),
        source: 'author',
        ...(coverUrl ? { coverUrl } : {}),
        ...(isbn ? { clickedIsbn: isbn } : {}),
        ...(book.volumeInfo.title ? { clickedTitle: book.volumeInfo.title } : {}),
        ...(book.volumeInfo.authors?.length ? { clickedAuthors: JSON.stringify(book.volumeInfo.authors) } : {}),
        ...(rating !== null ? { clickedRating: String(rating) } : {}),
        ...(ratingsCount !== null ? { clickedRatingsCount: String(ratingsCount) } : {}),
      },
    });
  }

  function renderBook({
    item,
  }: {
    item:
      AuthorBookResult;
  }) {
    const info =
      item.book
        .volumeInfo;

    const coverUrl = getNovoriSearchBookCover(item.book);

    return (
      <Pressable
        onPress={() =>
          openBook(
            item
          )
        }
        style={({ pressed }) => [
          styles.bookCard,
          pressed &&
            styles.pressed,
        ]}
      >
        {(item.book.id || coverUrl) ? (
          <BookCoverImage
            googleBookId={item.book.id}
            isbn={getNovoriSearchBookIsbn(item.book)}
            existingCoverUrl={coverUrl}
            style={
              styles.cover
            }
          />
        ) : (
          <View
            style={
              styles.coverPlaceholder
            }
          >
            <Ionicons
              name="book-outline"
              size={28}
              color={
                colors.mutedText
              }
            />
          </View>
        )}

        <View
          style={
            styles.bookCopy
          }
        >
          <Text
            style={
              styles.bookTitle
            }
            numberOfLines={
              2
            }
          >
            {displayBookTitle(info.title ?? 'Untitled')}
          </Text>

          {info.publishedDate ? (
            <Text
              style={
                styles.published
              }
            >
              {info.publishedDate.slice(
                0,
                4
              )}
            </Text>
          ) : null}

          <BookSearchRatings book={item.book}/>

          <Text
            style={
              styles.viewBook
            }
          >
            View book
          </Text>
        </View>
      </Pressable>
    );
  }

  return (
    <SafeAreaView
      style={
        styles.safeArea
      }
    >
      <View
        style={
          styles.header
        }
      >
        <Pressable
          onPress={() =>
            router.canGoBack()
              ? router.back()
              : router.replace(
                  '/(tabs)/discover'
                )
          }
          hitSlop={
            10
          }
          style={({ pressed }) => [
            styles.backButton,
            pressed &&
              styles.pressed,
          ]}
        >
          <Ionicons
            name="chevron-back"
            size={22}
            color={
              colors.gold
            }
          />
        </Pressable>

        <View
          style={
            styles.headerCopy
          }
        >
          <Text
            style={
              styles.eyebrow
            }
          >
            AUTHOR
          </Text>

          <Text
            style={
              styles.heading
            }
            numberOfLines={
              2
            }
          >
            {authorName}
          </Text>
        </View>
      </View>

      {loading ? (
        <View
          style={
            styles.centerState
          }
        >
          <ActivityIndicator
            size="small"
            color={
              colors.gold
            }
          />

          <Text
            style={
              styles.stateText
            }
          >
            Finding books by{' '}
            {authorName}…
          </Text>
        </View>
      ) : error ? (
        <View
          style={
            styles.centerState
          }
        >
          <Text
            style={
              styles.stateTitle
            }
          >
            Couldn’t load books
          </Text>

          <Text
            style={
              styles.stateText
            }
          >
            {error}
          </Text>
          <Pressable accessibilityRole="button" onPress={submit} style={styles.sortButton}>
            <Text style={styles.viewBook}>Try again</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList {...browsingScroll}
          data={
            sortedBooks
          }
          keyExtractor={(
            item
          ) =>
            item.book.id
          }
          renderItem={
            renderBook
          }
          contentContainerStyle={[
            styles.listContent,
            sortedBooks.length ===
              0 &&
              styles.emptyList,
          ]}
          ListHeaderComponent={
            sortedBooks.length >
            0 ? (
              <View
                style={
                  styles.listHeader
                }
              >
                <Text
                  style={
                    styles.sortNote
                  }
                >
                  Other books
                </Text>

                <View
                  style={
                    styles.sortControl
                  }
                >
                  {(
                    [
                      'popularity',
                      'newest',
                    ] as const
                  ).map(
                    (
                      option
                    ) => {
                      const selected =
                        sortMode ===
                        option;

                      return (
                        <Pressable
                          key={
                            option
                          }
                          onPress={() =>
                            setSortMode(
                              option
                            )
                          }
                          style={[
                            styles.sortButton,
                            selected &&
                              styles.sortButtonActive,
                          ]}
                        >
                          <Text
                            style={[
                              styles.sortButtonText,
                              selected &&
                                styles.sortButtonTextActive,
                            ]}
                          >
                            {option ===
                            'popularity'
                              ? 'Popularity'
                              : 'Newest'}
                          </Text>
                        </Pressable>
                      );
                    }
                  )}
                </View>
              </View>
            ) : null
          }
          ListFooterComponent={<BookSearchPageFooter {...pagination}/>}
          ListEmptyComponent={
            <View
              style={
                styles.centerState
              }
            >
              <Text
                style={
                  styles.stateTitle
                }
              >
                No other books found
              </Text>

              <Text
                style={
                  styles.stateText
                }
              >
                {pagination.hasMore ? 'Load more books to continue browsing.' : 'Novori didn’t find another distinct title for this author.'}
              </Text>
            </View>
          }
        />
      )}
    </SafeAreaView>
  );
}

function createStyles(
  colors:
    NovoriColors
) {
  return StyleSheet.create({
    safeArea: {
      flex: 1,
      backgroundColor:
        colors.background,
    },

    header: {
      width: '100%',
      maxWidth: '100%',
      alignSelf:
        'center',
      flexDirection:
        'row',
      alignItems:
        'flex-start',
      paddingHorizontal:
        20,
      paddingTop: 8,
      paddingBottom:
        14,
    },

    backButton: {
      width: 38,
      height: 38,
      borderRadius:
        12,
      alignItems:
        'center',
      justifyContent:
        'center',
      marginRight: 8,
    },

    headerCopy: {
      flex: 1,
      minWidth: 0,
    },

    eyebrow: {
      color:
        colors.mutedText,
      fontFamily:
        'Inter_700Bold',
      fontSize: 9,
      letterSpacing:
        1.2,
      marginBottom: 3,
    },

    heading: {
      color:
        colors.gold,
      fontFamily:
        'PlayfairDisplay_700Bold',
      fontSize: 30,
      lineHeight: 35,
    },

    listContent: {
      width: '100%',
      maxWidth: '100%',
      alignSelf:
        'center',
      paddingHorizontal:
        20,
      paddingBottom:
        48,
    },

    emptyList: {
      flexGrow: 1,
    },

    listHeader: {
      flexDirection:
        'row',
      alignItems:
        'center',
      justifyContent:
        'space-between',
      gap: 12,
      marginBottom: 12,
    },

    sortNote: {
      color:
        colors.mutedText,
      fontFamily:
        'Inter_600SemiBold',
      fontSize: 12,
      lineHeight: 17,
    },

    sortControl: {
      flexDirection:
        'row',
      padding: 3,
      borderRadius: 11,
      borderWidth: 1,
      borderColor:
        colors.border,
      backgroundColor:
        colors.surface,
    },

    sortButton: {
      minHeight: 30,
      paddingHorizontal: 10,
      alignItems:
        'center',
      justifyContent:
        'center',
      borderRadius: 8,
    },

    sortButtonActive: {
      backgroundColor:
        colors.elevated,
    },

    sortButtonText: {
      color:
        colors.mutedText,
      fontFamily:
        'Inter_600SemiBold',
      fontSize: 10.5,
    },

    sortButtonTextActive: {
      color:
        colors.gold,
      fontFamily:
        'Inter_700Bold',
    },

    bookCard: {
      flexDirection:
        'row',
      minHeight: 132,
      marginBottom: 12,
      padding: 11,
      borderRadius: 16,
      borderWidth: 1,
      borderColor:
        colors.border,
      backgroundColor:
        colors.surface,
    },

    cover: {
      width: 76,
      height: 114,
      borderRadius: 8,
      backgroundColor:
        colors.elevated,
    },

    coverPlaceholder: {
      width: 76,
      height: 114,
      borderRadius: 8,
      alignItems:
        'center',
      justifyContent:
        'center',
      backgroundColor:
        colors.elevated,
    },

    bookCopy: {
      flex: 1,
      minWidth: 0,
      marginLeft: 13,
      justifyContent:
        'center',
    },

    bookTitle: {
      color:
        colors.text,
      fontFamily:
        'PlayfairDisplay_600SemiBold',
      fontSize: 17,
      lineHeight: 21,
    },

    published: {
      color:
        colors.mutedText,
      fontFamily:
        'Inter_400Regular',
      fontSize: 11,
      marginTop: 4,
    },

    viewBook: {
      color:
        colors.gold,
      fontFamily:
        'Inter_600SemiBold',
      fontSize: 11,
      marginTop: 9,
    },

    centerState: {
      flex: 1,
      alignItems:
        'center',
      justifyContent:
        'center',
      paddingHorizontal:
        32,
      paddingBottom:
        80,
    },

    stateTitle: {
      color:
        colors.text,
      fontFamily:
        'PlayfairDisplay_600SemiBold',
      fontSize: 21,
      textAlign:
        'center',
    },

    stateText: {
      color:
        colors.mutedText,
      fontFamily:
        'Inter_400Regular',
      fontSize: 13,
      lineHeight: 19,
      textAlign:
        'center',
      marginTop: 8,
    },

    pressed: {
      opacity: 0.68,
    },
  });
}
