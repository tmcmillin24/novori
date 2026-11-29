import { rememberEditionPages, applyEditionPages } from './edition-pages';
import type { SearchSeriesLink } from './discover-book-opening';
import { normalizeBookGenres } from '../../supabase/functions/_shared/book-genres';
import { bookWorkDetails, fillMissingBookSynopsis } from './book-work-details';
import { createBookReadCache } from './book-read-cache';
import { rememberBookPublications } from './book-publication';
import { normalizeIsbnDbEdition, cleanCatalogBookTitle, stripCatalogSeriesPosition, displayBookTitle, audioEditionPenalty, validPublicationDate, normalizeCatalogAuthor, isCatalogAdaptation, isCatalogCollection, isCatalogSupplement } from '../../supabase/functions/_shared/book-edition-metadata';
import { isEnglishBookLanguage } from '../../supabase/functions/_shared/book-language';
import { getCanonicalBookCover, getCanonicalBookCoverRevision, publishCatalogCovers, resolveCanonicalBookCover } from './canonical-book-covers';
import { supabase } from './supabase';
import { fetchGoogleBooksJson } from './google-books';
import {
  getBookCoverPlan,
} from './book-covers';

export type GoogleBookSearchItem = {
  novoriCatalog?: { reviewsCount?: number | null };
  novoriSearch?: { pendingKey?: string; verifySeries?: true };
  novoriDetails?: { bookId: string; isbns: string[] };
  novoriPublication?: { title: string; authors?: string[]; releaseDate?: string | null };
  id: string;
  source?: { provider?: string; isbn13?: string };
  novoriEdition?: { binding?: string; format?: string; originalTitle?: string };
  novoriWork?: {
    key: string;
    canonicalTitle: string;
    primaryAuthor: string;
    googleBookIds: string[];
    isbns: string[];
    hardcoverRating?: number | null;
    hardcoverRatingsCount?: number | null;
    hardcoverUsersCount?: number | null;
    hardcoverReviewsCount?: number | null;
    canonicalCoverUrl?: string | null;
    hardcoverBookId?: number;
    preferredEdition?: boolean;
    series?: SearchSeriesLink;
    resolvedSeriesEdition?: boolean;
  };
  volumeInfo: {
    title?: string;
    subtitle?: string;
    authors?: string[];
    publishedDate?: string;
    publisher?: string;
    description?: string;
    imageLinks?: {
      smallThumbnail?: string;
      thumbnail?: string;
      small?: string;
      medium?: string;
      large?: string;
      extraLarge?: string;
    };
    industryIdentifiers?: {
      type: string;
      identifier: string;
    }[];
    pageCount?: number;
    categories?: string[];
    averageRating?: number;
    ratingsCount?: number;
    language?: string;
  };
  saleInfo?: {
    country?: string;
  };
};

type GoogleBooksResponse = {
  totalItems?: number;
  items?: GoogleBookSearchItem[];
};

export function getNovoriSearchBookIsbn(
  book: GoogleBookSearchItem
) {
  const identifiers =
    book.volumeInfo
      .industryIdentifiers ??
    [];

  return (
    identifiers.find(
      (
        identifier
      ) =>
        identifier.type ===
        'ISBN_13'
    )?.identifier ??
    identifiers.find(
      (
        identifier
      ) =>
        identifier.type ===
        'ISBN_10'
    )?.identifier ??
    book.source?.isbn13 ??
    (book.novoriWork?.hardcoverBookId ? null : book.novoriWork?.isbns?.[0]) ??
    null
  );
}

/** The author card may represent another already selected printing of the same verified work. */
export function searchBookIncludesEdition(book: GoogleBookSearchItem, editionId: string) {
  return book.id === editionId || Boolean(book.novoriWork?.hardcoverBookId && book.novoriWork.googleBookIds.includes(editionId));
}

export function getNovoriSearchBookCover(
  book: GoogleBookSearchItem
) {
  const canonicalCover =
    getCanonicalBookCover({ googleBookId: book.id }) ??
    book.novoriWork
      ?.canonicalCoverUrl ??
    null;

  const plan =
    getBookCoverPlan({
      imageLinks:
        book.volumeInfo
          .imageLinks,
      isbn:
        getNovoriSearchBookIsbn(
          book
        ),
      existingCoverUrl:
        canonicalCover,
    });

  return (
    canonicalCover ??
    plan.primaryUrl ??
    plan.fallbackUrl ??
    null
  );
}

export async function resolveNovoriSearchBookCover(
  book: GoogleBookSearchItem
) {
  const canonicalCover =
    book.novoriWork
      ?.canonicalCoverUrl ??
    null;

  return (
    await resolveCanonicalBookCover({
      googleBookId: book.id,
      imageLinks:
        book.volumeInfo
          .imageLinks,
      isbn:
        getNovoriSearchBookIsbn(
          book
        ),
      existingCoverUrl:
        canonicalCover,
    })
  ) ??
    getNovoriSearchBookCover(
      book
    );
}

async function fetchSharedGoogleBooksSearch(
  searchTerm: string, startIndex = 0
) {
  return fetchGoogleBooksJson<
    GoogleBooksResponse
  >(
    `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(
      searchTerm
    )}&startIndex=${startIndex}&maxResults=${BOOK_SEARCH_PAGE_SIZE}&printType=books&projection=full`
  );
}

async function attachCatalogSearchCovers(
  books: GoogleBookSearchItem[]
) {
  if (
    books.length ===
    0
  ) {
    return;
  }

  try {
    const volumeIds =
      books.map(
        (
          book
        ) =>
          book.id
      );

    const readRevision = getCanonicalBookCoverRevision();
    const {
      data,
      error,
    } =
      await supabase.functions.invoke(
        'book-cover-selection',
        {
          body: {
            volumeIds,
          },
          timeout: 4000,
        }
      );

    if (error) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) console.info('[Novori] Search cover metadata unavailable.');
      return;
    }

    const response =
      data as
        | {
            ok?: boolean;
            data?: {
              covers?: Record<
                string,
                | string
                | null
              >;
            };
          }
        | null;

    if (
      response?.ok !==
      true
    ) {
      return;
    }

    rememberEditionPages((data as any)?.data?.pageCounts ?? {});
    const covers = response.data?.covers ?? {};
    const publications = (data as any)?.data?.publications ?? {};
    rememberBookPublications(Object.values(publications));
    for (const book of books) {
      book.volumeInfo = applyEditionPages(book).volumeInfo;
      const detail = (data as any)?.data?.details?.[book.id];
      book.volumeInfo.categories = normalizeBookGenres(detail?.genres?.length ? detail.genres : book.volumeInfo.categories);
      if (Number.isSafeInteger(detail?.reviewsCount) && detail.reviewsCount >= 0) {
        book.novoriCatalog = {reviewsCount: detail.reviewsCount};
        if (book.novoriWork) book.novoriWork.hardcoverReviewsCount ??= detail.reviewsCount;
      }
      if (publications[book.id]) book.novoriPublication = publications[book.id];
    }
    publishCatalogCovers(covers, (data as any)?.data?.details ?? {}, readRevision);

    for (
      const book of
        books
    ) {
      const selectedCover = getCanonicalBookCover({ googleBookId: book.id });

      if (
        !selectedCover ||
        !book.novoriWork
      ) {
        continue;
      }

      book.novoriWork = {
        ...book.novoriWork,
        canonicalCoverUrl:
          selectedCover,
      };
    }
  } catch {
    if (typeof __DEV__ !== 'undefined' && __DEV__) console.info('[Novori] Search cover metadata unavailable.');
  }
}

type HardcoverSearchPopularityResponse = {
  cacheTrace?: { upstream?: Record<string, number> };
  popularity?: Record<
    string,
    {
      usersCount: number;
      rating: number | null;
      ratingsCount?: number | null;
      reviewsCount?: number | null;
      hardcoverBookId?: number;
      work?: {
        title: string;
        isbns: string[];
        series?: { id: number; name: string; position: number | null };
        resolvedSeriesEdition?: boolean;
      };
    }
  >;
  catalogEditions?: Record<string, GoogleBookSearchItem>;
  incomplete?: boolean;
  error?: string;
};

function normalizeTitle(value?: string) {
  return (value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function getTrigramSimilarity(
  left: string,
  right: string
) {
  if (
    !left ||
    !right
  ) {
    return 0;
  }

  if (
    left === right
  ) {
    return 1;
  }

  const makeTrigrams = (
    value: string
  ) => {
    const padded =
      `  ${value} `;

    const trigrams:
      string[] = [];

    for (
      let index = 0;
      index <=
      padded.length -
        3;
      index += 1
    ) {
      trigrams.push(
        padded.slice(
          index,
          index + 3
        )
      );
    }

    return trigrams;
  };

  const leftTrigrams =
    makeTrigrams(
      left
    );
  const rightTrigrams =
    makeTrigrams(
      right
    );

  const rightCounts =
    new Map<
      string,
      number
    >();

  for (
    const trigram of
      rightTrigrams
  ) {
    rightCounts.set(
      trigram,
      (
        rightCounts.get(
          trigram
        ) ??
        0
      ) + 1
    );
  }

  let overlap =
    0;

  for (
    const trigram of
      leftTrigrams
  ) {
    const count =
      rightCounts.get(
        trigram
      ) ??
      0;

    if (
      count <=
      0
    ) {
      continue;
    }

    overlap += 1;
    rightCounts.set(
      trigram,
      count - 1
    );
  }

  return (
    2 *
    overlap
  ) /
    (
      leftTrigrams.length +
      rightTrigrams.length
    );
}

function getFuzzyTextSimilarity(
  query: string,
  candidate: string
) {
  if (
    !query ||
    !candidate
  ) {
    return 0;
  }

  const trigram =
    getTrigramSimilarity(
      query,
      candidate
    );

  const queryWords =
    query
      .split(' ')
      .filter(Boolean);

  const candidateWords =
    candidate
      .split(' ')
      .filter(Boolean);

  if (
    queryWords.length ===
      0 ||
    candidateWords.length ===
      0
  ) {
    return trigram;
  }

  let matchedWords =
    0;

  for (
    const queryWord of
      queryWords
  ) {
    const bestWordMatch =
      Math.max(
        0,
        ...candidateWords.map(
          (
            candidateWord
          ) =>
            getTrigramSimilarity(
              queryWord,
              candidateWord
            )
        )
      );

    if (
      bestWordMatch >=
      0.72
    ) {
      matchedWords +=
        1;
    }
  }

  const wordCoverage =
    matchedWords /
    queryWords.length;

  return Math.max(
    trigram,
    wordCoverage *
      0.92
  );
}

const DERIVATIVE_TITLE_PREFIXES = [
  'summary of ',
  'summary for ',
  'summary ',
  'book summary ',
  'workbook for ',
  'workbook ',
  'study guide for ',
  'study guide ',
  'analysis of ',
  'analysis for ',
  'review and analysis of ',
  'review and analysis ',
  'key takeaways from ',
  'key takeaways ',
  'companion to ',
  'unofficial guide to ',
  'unofficial summary ',
  'journal for ',
  'guided journal for ',
  'companion journal for ',
  'planner for ',
  'coloring book for ',
  'official coloring book for ',
  'activity book for ',
  'puzzle book for ',
];

function stripLeadingTitleArticle(
  value: string
) {
  return value.replace(
    /^(?:the|a|an)\s+/,
    ''
  );
}

function hasDerivativeSearchIntent(
  normalizedQuery: string
) {
  const queryWithoutArticle =
    stripLeadingTitleArticle(
      normalizedQuery
    );

  return (
    DERIVATIVE_TITLE_PREFIXES.some(
      (
        prefix
      ) =>
        queryWithoutArticle.startsWith(
          prefix.trim()
        )
    ) ||
    /\b(?:colou?ring book|activity book|puzzle book|workbook|study guide|book summary|companion journal|guided journal|planner|calendar|dramatized adaptation|dramatised adaptation)\b/.test(
      normalizedQuery
    )
  );
}

function isLikelyDerivativeTitle(
  book: GoogleBookSearchItem
) {
  if (isCatalogSupplement(book)) return true;
  const title =
    normalizeTitle(
      book.volumeInfo.title
    );

  const titleWithoutArticle =
    stripLeadingTitleArticle(
      title
    );

  if (
    DERIVATIVE_TITLE_PREFIXES.some(
      (
        prefix
      ) =>
        titleWithoutArticle.startsWith(
          prefix
        )
    )
  ) {
    return true;
  }

  const derivativeSuffixes = [
    ' summary',
    ' workbook',
    ' study guide',
    ' journal',
    ' guided journal',
    ' companion journal',
    ' companion',
    ' planner',
    ' key takeaways',
    ' review and analysis',
    ' coloring book',
    ' official coloring book',
    ' activity book',
    ' puzzle book',
  ];

  if (
    derivativeSuffixes.some(
      (
        suffix
      ) =>
        title.endsWith(
          suffix
        )
    )
  ) {
    return true;
  }

  const categories =
    (
      book.volumeInfo
        .categories ??
      []
    )
      .map(
        normalizeTitle
      )
      .join(' ');

  return (
    categories.includes(
      'study aids book notes'
    ) ||
    categories.includes(
      'study aids'
    ) &&
    (
      title.includes(
        'summary'
      ) ||
      title.includes(
        'workbook'
      ) ||
      title.includes(
        'study guide'
      ) ||
      title.includes(
        'journal'
      )
    )
  );
}

function isLikelyExactTitleExpansionNoise(
  book: GoogleBookSearchItem,
  normalizedQuery: string
) {
  const title =
    normalizeTitle(
      book.volumeInfo.title
    );

  const canonicalTitle =
    getCanonicalWorkTitleForBook(
      book
    );

  const candidates =
    Array.from(
      new Set([
        title,
        canonicalTitle,
      ])
    ).filter(Boolean);

  for (
    const candidateTitle of
      candidates
  ) {
    if (
      candidateTitle ===
        normalizedQuery ||
      !candidateTitle.startsWith(
        `${normalizedQuery} `
      )
    ) {
      continue;
    }

    const suffix =
      candidateTitle
        .slice(
          normalizedQuery.length
        )
        .trim();

    if (
      /^(?:(?:the\s+)?official\s+)?(?:coloring|activity|puzzle)\s+book\b/.test(
        suffix
      ) ||
      /^part\s+(?:\d+|[ivxlcdm]+)\b/.test(
        suffix
      ) ||
      /^(?:book|volume|vol)\s+(?:\d+|[ivxlcdm]+)\b/.test(
        suffix
      ) ||
      /^(?:\d+|ii|iii|iv|v|vi|vii|viii|ix|x)\b/.test(
        suffix
      )
    ) {
      return true;
    }
  }

  return false;
}

function filterExactTitleSearchNoise(
  books: GoogleBookSearchItem[],
  normalizedQuery: string
) {
  if (
    !normalizedQuery ||
    hasDerivativeSearchIntent(
      normalizedQuery
    ) ||
    hasCollectionSearchIntent(
      normalizedQuery
    ) ||
    hasEditionSearchIntent(
      normalizedQuery
    )
  ) {
    return books;
  }

  const exactMatches =
    books.filter(
      (
        book
      ) =>
        getTitleSearchRelevance(
          book,
          normalizedQuery
        ) === 400
    );

  if (
    exactMatches.length ===
      0
  ) {
    return books;
  }

  const exactAuthor =
    normalizeTitle(
      exactMatches.find(
        (
          book
        ) =>
          Boolean(
            book.volumeInfo
              .authors?.[0]
          )
      )?.volumeInfo
        .authors?.[0]
    );

  return books.filter(
    (
      book
    ) => {
      const relevance =
        getTitleSearchRelevance(
          book,
          normalizedQuery
        );

      if (
        relevance < 100
      ) {
        return false;
      }

      if (
        relevance === 400
      ) {
        return true;
      }

      if (
        isLikelyExactTitleExpansionNoise(
          book,
          normalizedQuery
        )
      ) {
        return false;
      }

      const title =
        normalizeTitle(
          book.volumeInfo.title
        );

      const canonicalTitle =
        getCanonicalWorkTitleForBook(
          book
        );

      const expandsExactTitle =
        title.startsWith(
          `${normalizedQuery} `
        ) ||
        canonicalTitle.startsWith(
          `${normalizedQuery} `
        );

      if (
        expandsExactTitle &&
        exactAuthor
      ) {
        const candidateAuthor =
          normalizeTitle(
            book.volumeInfo
              .authors?.[0]
          );

        if (
          !candidateAuthor ||
          candidateAuthor !==
            exactAuthor
        ) {
          return false;
        }
      }

      return true;
    }
  );
}

function filterDerivativeSearchResults(
  books:
    GoogleBookSearchItem[],
  normalizedQuery: string
) {
  if (
    hasDerivativeSearchIntent(
      normalizedQuery
    )
  ) {
    return books;
  }

  const primaryResults =
    books.filter(
      (
        book
      ) =>
        !isLikelyDerivativeTitle(
          book
        )
    );

  return primaryResults.length >
    0
    ? primaryResults
    : books;
}

function getSearchClassificationText(
  book: GoogleBookSearchItem
) {
  return normalizeTitle(
    [
      book.volumeInfo.title,
      book.volumeInfo.subtitle,
    ]
      .filter(Boolean)
      .join(' ')
  );
}

function hasCollectionSearchIntent(
  normalizedQuery: string
) {
  return (
    /\b(?:box set|boxed set|boxset|trilogy|omnibus|collection|bundle)\b/.test(
      normalizedQuery
    ) ||
    /\bcomplete\s+(?:series|trilogy|collection)\b/.test(
      normalizedQuery
    ) ||
    /\b(?:books?|volumes?)\s+\d+\s+(?:to|through|and)\s+\d+\b/.test(
      normalizedQuery
    )
  );
}

function isLikelyCollectionTitle(
  book: GoogleBookSearchItem
) {
  if (isCatalogCollection(book)) return true;
  const text =
    getSearchClassificationText(
      book
    );

  return (
    /\b(?:box set|boxed set|boxset|trilogy|omnibus|collection set|book bundle|series bundle)\b/.test(
      text
    ) ||
    /\bcomplete\s+(?:series|trilogy|collection)\b/.test(
      text
    ) ||
    /\b\d+\s+book\s+(?:set|collection|series)\b/.test(
      text
    ) ||
    /\b(?:books?|volumes?)\s+\d+\s+(?:to|through|and)\s+\d+\b/.test(
      text
    ) ||
    /\b(?:books?|volumes?)\s+\d+\s*[-–—]\s*\d+\b/.test(
      text
    )
  );
}

function hasEditionSearchIntent(
  normalizedQuery: string
) {
  return (
    /\b(?:edition|version)\b/.test(
      normalizedQuery
    ) ||
    /\b(?:anniversary|revised|updated|collector|collectors|deluxe|special|exclusive|hardcover|hardback|paperback|ebook|kindle|large print|mass market)\b/.test(
      normalizedQuery
    )
  );
}

function isLikelyEditionVariant(
  book: GoogleBookSearchItem
) {
  const text =
    getSearchClassificationText(
      book
    );

  const rawTitle =
    book.volumeInfo.title ??
    '';

  return (
    /\b(?:anniversary|revised|updated|collector|collectors|deluxe|special|exclusive)\b/.test(
      text
    ) ||
    /\b(?:hardcover|hardback|paperback|ebook|kindle|large print|mass market)\s+(?:edition|version)\b/.test(
      text
    ) ||
    /\b(?:edition|version)\b/.test(
      text
    ) &&
    /\b(?:special|collector|collectors|deluxe|anniversary|revised|updated|exclusive|hardcover|hardback|paperback|ebook|kindle|large print|mass market)\b/.test(
      text
    ) ||
    /\([A-Z0-9]+(?:-[A-Z0-9]+)+\)\s*$/.test(
      rawTitle
    )
  );
}

function hasObviousNonLatinMetadata(
  book: GoogleBookSearchItem
) {
  const metadata =
    [
      book.volumeInfo.title,
      ...(book.volumeInfo.authors ?? []),
    ]
      .filter(Boolean)
      .join(' ');

  return /[\u0370-\u03FF\u0400-\u052F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/.test(
    metadata
  );
}

function filterCollectionSearchResults(
  books:
    GoogleBookSearchItem[],
  normalizedQuery: string
) {
  if (
    hasCollectionSearchIntent(
      normalizedQuery
    )
  ) {
    return books;
  }

  const singleBookResults =
    books.filter(
      (
        book
      ) =>
        !isLikelyCollectionTitle(
          book
        )
    );

  return singleBookResults.length >
    0
    ? singleBookResults
    : books;
}

function filterLocaleNoise(
  books:
    GoogleBookSearchItem[],
  searchTerm: string
) {
  const queryHasNonLatin =
    /[\u0370-\u03FF\u0400-\u052F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/.test(
      searchTerm
    );

  if (
    queryHasNonLatin
  ) {
    return books;
  }

  const latinResults =
    books.filter(
      (
        book
      ) =>
        !hasObviousNonLatinMetadata(
          book
        )
    );

  return latinResults.length >
    0
    ? latinResults
    : books;
}

function getGoogleBookPopularity(
  book: GoogleBookSearchItem
) {
  return {
    ratingsCount:
      book.volumeInfo.ratingsCount ??
      0,
    averageRating:
      book.volumeInfo.averageRating ??
      0,
  };
}

function getBookIsbns(
  book: GoogleBookSearchItem
) {
  return (
    book.volumeInfo
      .industryIdentifiers ??
    []
  )
    .map(
      (identifier) =>
        identifier.identifier
          ?.replace(
            /[^0-9Xx]/g,
            ''
          )
          .toUpperCase()
    )
    .filter(
      (
        value
      ): value is string =>
        Boolean(value)
    );
}

const incompleteSearchResults = new WeakSet<object>();

async function getHardcoverPopularity(
  books: GoogleBookSearchItem[],
  allowTitleFallback = false,
  resolveWorks = false,
) {
  const preparedBooks =
    books
      .map(book => {
        const editionTitle = book.volumeInfo.title ?? '';
        const resolveWork = resolveWorks && canResolveCatalogWork(book);
        const title = resolveWork ? seriesSearchTitle(book) : editionTitle;
        const publisherTitle = book.novoriEdition?.originalTitle ?? editionTitle;
        return {
          googleBookId: book.id,
          title,
          authors: book.volumeInfo.authors ?? [],
          isbns: [...new Set([...(book.novoriWork?.isbns ?? []), ...getBookIsbns(book)])],
          ...(resolveWork && (stripCatalogSeriesPosition(publisherTitle) !== publisherTitle || title !== editionTitle)
            ? { seriesLabelAlias: true } : {}),
          ...(resolveWork ? { resolveWork: true } : {}),
        };
      })
      .filter(
        (book) =>
          allowTitleFallback
            ? Boolean(
                book.title
              )
            : book.isbns.length >
              0
      );

  let complete = true;
  const popularity: NonNullable<HardcoverSearchPopularityResponse['popularity']> = {};
  const catalogEditions: NonNullable<HardcoverSearchPopularityResponse['catalogEditions']> = {};

  const batches:
    typeof preparedBooks[] =
    [];

  for (
    let index = 0;
    index <
    preparedBooks.length;
    index += 40
  ) {
    batches.push(
      preparedBooks.slice(
        index,
        index + 40
      )
    );
  }

  for (
    const batch of
    batches
  ) {
    try {
      const {
        data,
        error:
          functionError,
      } =
        await supabase.functions.invoke(
          'hardcover-search-popularity',
          {
            body: {
              books:
                batch,
              allowTitleFallback,
              ...(resolveWorks ? { resolveWorks: true } : {}),
            },
            timeout: 8000,
          }
        );

      const response = data as HardcoverSearchPopularityResponse | null;
      if (functionError || response?.error || !response?.popularity) {
        complete = false;
        continue;
      }
      if (response.incomplete) complete = false;
      Object.assign(popularity, response.popularity);
      Object.assign(catalogEditions, response.catalogEditions);
    } catch {
      complete = false;
    }
  }

  return { popularity, catalogEditions, complete };
}

function compareBookPopularity(
  a: GoogleBookSearchItem,
  b: GoogleBookSearchItem,
  hardcoverPopularity: Record<string, { usersCount: number; rating: number | null; reviewsCount?: number | null }>
) {
  const left = hardcoverPopularity[a.id], right = hardcoverPopularity[b.id];
  return (right?.usersCount ?? b.novoriWork?.hardcoverUsersCount ?? 0) -
    (left?.usersCount ?? a.novoriWork?.hardcoverUsersCount ?? 0) ||
    (right?.reviewsCount ?? b.novoriWork?.hardcoverReviewsCount ?? 0) -
    (left?.reviewsCount ?? a.novoriWork?.hardcoverReviewsCount ?? 0);
}

function matchesTitleAndAuthorQuery(book: GoogleBookSearchItem, normalizedQuery: string) {
  const title = getCanonicalWorkTitleForBook(book);
  if (!title || !normalizedQuery.startsWith(`${title} `)) return false;
  const authorTerms = normalizedQuery.slice(title.length + 1).replace(/^by\s+/, '').split(' ').filter(Boolean);
  return authorTerms.length > 0 && (book.volumeInfo.authors ?? []).some(author => {
    const words = normalizeTitle(author).split(' ');
    return authorTerms.every(term => words.some(word => word.startsWith(term)));
  });
}

function getTitleAuthorRefinementQuery(books: GoogleBookSearchItem[], normalizedQuery: string) {
  if (hasDerivativeSearchIntent(normalizedQuery) || hasCollectionSearchIntent(normalizedQuery) || hasEditionSearchIntent(normalizedQuery)) return null;
  const titles = books.map(getCanonicalWorkTitleForBook)
    .filter(title => title.split(' ').length >= 2 && normalizedQuery.startsWith(`${title} `))
    .sort((a, b) => b.length - a.length);
  const title = titles[0];
  if (!title) return null;
  const author = normalizedQuery.slice(title.length + 1).replace(/^by\s+/, '');
  const terms = author.split(' ').filter(Boolean);
  if (terms.length < 1 || terms.length > 4 || terms.some(term => term.length < 2)) return null;
  return `intitle:"${title}" inauthor:"${author}"`;
}

const weakTitleWords = new Set(['the','and','for','with','from','into','of','in','an','a','to','on']);
const isDistinctiveTitleWord = (word: string) => word.length >= 3 && !weakTitleWords.has(word);

function isSmallTitleTypo(a: string, b: string) {
  if (Math.min(a.length, b.length) < 3 || Math.abs(a.length - b.length) > 1) return false;
  let difference = 0;
  while (difference < Math.min(a.length,b.length) && a[difference] === b[difference]) difference++;
  if (a.length !== b.length) {
    const [longer, shorter] = a.length > b.length ? [a,b] : [b,a];
    return longer.slice(difference + 1) === shorter.slice(difference);
  }
  return a.slice(difference + 1) === b.slice(difference + 1) ||
    (a[difference] === b[difference + 1] && a[difference + 1] === b[difference] &&
      a.slice(difference + 2) === b.slice(difference + 2));
}

function matchesOneMisspelledTitleWord(query: string, candidate: string) {
  const words = stripLeadingTitleArticle(query).split(' ');
  const title = stripLeadingTitleArticle(candidate).split(' ');
  if (words.length < 2 || title.length < words.length) return false;
  for (let start = 0; start <= title.length - words.length; start++) {
    const differences = words.map((word,index)=>({word, actual:title[start+index]})).filter(pair=>pair.word!==pair.actual);
    if (differences.length !== 1) continue;
    const exactAnchors = words.filter((word,index)=>isDistinctiveTitleWord(word) && title[start+index]===word).length;
    if (exactAnchors >= 2 || (exactAnchors >= 1 && isSmallTitleTypo(differences[0].word,differences[0].actual))) return true;
  }
  return false;
}

function getTitleSearchRelevance(
  book: GoogleBookSearchItem,
  normalizedQuery: string
) {
  const title =
    normalizeTitle(
      book.volumeInfo.title
    );

  const canonicalTitle =
    getCanonicalWorkTitleForBook(
      book
    );

  if (
    !title ||
    !normalizedQuery
  ) {
    return 0;
  }

  if (matchesTitleAndAuthorQuery(book, normalizedQuery)) return 400;

  if (
    title ===
      normalizedQuery ||
    canonicalTitle ===
      normalizedQuery ||
    stripLeadingTitleArticle(canonicalTitle) === stripLeadingTitleArticle(normalizedQuery)
  ) {
    return 400;
  }

  if (
    title.startsWith(
      `${normalizedQuery} `
    )
  ) {
    return 300;
  }

  if (
    title.includes(
      normalizedQuery
    )
  ) {
    return 200;
  }

  const queryWords =
    normalizedQuery
      .split(' ')
      .filter(Boolean);

  if (
    queryWords.length > 0 &&
    queryWords.every(
      (word) =>
        title.includes(
          word
        )
    )
  ) {
    return 100;
  }

  if (matchesOneMisspelledTitleWord(normalizedQuery, title) ||
      matchesOneMisspelledTitleWord(normalizedQuery, canonicalTitle)) return 95;

  const fuzzySimilarity =
    Math.max(
      getFuzzyTextSimilarity(
        normalizedQuery,
        title
      ),
      getFuzzyTextSimilarity(
        normalizedQuery,
        canonicalTitle
      )
    );

  if (
    fuzzySimilarity >=
      0.82
  ) {
    return 90;
  }

  if (
    fuzzySimilarity >=
      0.70
  ) {
    return 70;
  }

  if (
    fuzzySimilarity >=
      0.58
  ) {
    return 50;
  }

  return 0;
}

function getAuthorSearchRelevance(
  book: GoogleBookSearchItem,
  normalizedQuery: string
) {
  const authors =
    book.volumeInfo.authors ??
    [];

  let best =
    0;

  for (
    const author of authors
  ) {
    const normalizedAuthor =
      normalizeTitle(normalizeCatalogAuthor(author));

    if (
      !normalizedAuthor
    ) {
      continue;
    }

    if (
      normalizedAuthor === normalizedQuery ||
      normalizedAuthor.replace(/\s/g, '') === normalizedQuery.replace(/\s/g, '')
    ) {
      best =
        Math.max(
          best,
          400
        );
      continue;
    }

    if (
      normalizedAuthor.startsWith(
        `${normalizedQuery} `
      ) ||
      normalizedQuery.startsWith(
        `${normalizedAuthor} `
      )
    ) {
      best =
        Math.max(
          best,
          300
        );
      continue;
    }

    if (
      normalizedAuthor.includes(
        normalizedQuery
      ) ||
      normalizedQuery.includes(
        normalizedAuthor
      )
    ) {
      best =
        Math.max(
          best,
          200
        );
      continue;
    }

    const queryWords =
      normalizedQuery
        .split(' ')
        .filter(Boolean);

    if (
      queryWords.length > 0 &&
      queryWords.every(
        (word) =>
          normalizedAuthor.includes(
            word
          )
      )
    ) {
      best =
        Math.max(
          best,
          100
        );
      continue;
    }

    const fuzzySimilarity =
      getFuzzyTextSimilarity(
        normalizedQuery,
        normalizedAuthor
      );

    if (
      fuzzySimilarity >=
        0.82
    ) {
      best =
        Math.max(
          best,
          90
        );
    } else if (
      fuzzySimilarity >=
        0.70
    ) {
      best =
        Math.max(
          best,
          70
        );
    } else if (
      fuzzySimilarity >=
        0.58
    ) {
      best =
        Math.max(
          best,
          50
        );
    }
  }

  return best;
}

// Adaptations are distinct works, not editions of the prose novel.
function isGraphicAdaptation(book: GoogleBookSearchItem) {
  return /\b(?:graphic novel|graphic adaptation|comic adaptation|manga adaptation)\b/i.test(
    [book.volumeInfo.title, book.volumeInfo.subtitle].filter(Boolean).join(' ')
  );
}

// Product tier precedes popularity, so companion products cannot displace books.
function searchProductTier(book: GoogleBookSearchItem) {
  return isLikelyCollectionTitle(book) ? 2 : Number(isLikelyDerivativeTitle(book));
}

function canResolveCatalogWork(book: GoogleBookSearchItem) {
  return !searchProductTier(book) && !isCatalogAdaptation(book) &&
    !audioEditionPenalty(book) && Boolean(book.volumeInfo.authors?.length);
}

function seriesSearchTitle(book: GoogleBookSearchItem) {
  const title = book.volumeInfo.title ?? '';
  return canResolveCatalogWork(book) ? stripCatalogSeriesPosition(title) : title;
}

function applySearchWork(
  book: GoogleBookSearchItem,
  counts: NonNullable<HardcoverSearchPopularityResponse['popularity']>[string] | undefined,
  cachedEdition: GoogleBookSearchItem | undefined,
  authorSearch: boolean,
) {
  const work = book.novoriWork;
  if (!work || !canResolveCatalogWork(book)) return book;
  const title = seriesSearchTitle(book);
  const id = counts?.hardcoverBookId;
  const knownId = typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : undefined;
  const matchTitle = (value: string) => stripLeadingTitleArticle(getCanonicalWorkTitle(value));
  const workTitle = counts?.work?.title?.trim();
  const verifiedTitle = knownId && workTitle && matchTitle(title) && matchTitle(workTitle) === matchTitle(title)
    ? workTitle : undefined;
  // Older rating responses can decorate author cards without choosing an edition.
  if (!verifiedTitle && (!authorSearch || workTitle)) return book;
  const knownTitle = verifiedTitle ?? title;
  const facts = counts?.work?.series;
  const workIsbns = counts?.work?.isbns ?? [];
  const series = verifiedTitle && knownId && facts && Number.isSafeInteger(facts.id) &&
    facts.id > 0 && typeof facts.name === 'string' && facts.name.trim()
    ? { id: facts.id, name: facts.name, bookId: knownId, position: facts.position, isbns: workIsbns }
    : undefined;
  const verifiedIsbns = new Set(workIsbns.map(normalizeSearchIsbn).filter(Boolean));
  // A verified work can point to a better reading edition. Its selected ID,
  // ISBN, format and cover remain from the same edition.
  const candidate = cachedEdition && /^[\w-]{1,200}$/.test(cachedEdition.id ?? '') &&
    Boolean(cachedEdition.volumeInfo?.title) &&
    (isEnglishBookLanguage(cachedEdition.volumeInfo.language) ||
      (series && counts?.work?.resolvedSeriesEdition && /^(?:und|unknown|undetermined)?$/i.test(cachedEdition.volumeInfo.language?.trim() ?? ''))) &&
    canResolveCatalogWork(cachedEdition) &&
    matchTitle(seriesSearchTitle(cachedEdition)) === matchTitle(knownTitle) &&
    (book.volumeInfo.authors ?? []).some(author => cachedEdition.volumeInfo.authors?.some(name =>
      normalizeTitle(normalizeCatalogAuthor(author)) === normalizeTitle(normalizeCatalogAuthor(name)))) &&
    [...getBookIsbns(cachedEdition), cachedEdition.source?.isbn13 ?? '']
      .some(isbn => verifiedIsbns.has(normalizeSearchIsbn(isbn))) ? cachedEdition : undefined;
  const edition = knownId && candidate && candidate.id !== book.id ? candidate : book;
  const resolvedSeriesEdition = Boolean(series && candidate && counts?.work?.resolvedSeriesEdition);
  const originalTitle = edition.volumeInfo.title;
  const displayed = displayBookTitle(knownTitle);
  return {
    ...edition,
    novoriEdition: originalTitle && originalTitle !== displayed
      ? { ...edition.novoriEdition, originalTitle: edition.novoriEdition?.originalTitle ?? originalTitle }
      : edition.novoriEdition,
    novoriWork: {
      ...work,
      ...(knownId ? { hardcoverBookId: knownId, key: `hardcover:${knownId}` } : {}),
      canonicalTitle: getCanonicalWorkTitle(knownTitle),
      preferredEdition: edition !== book || resolvedSeriesEdition,
      ...(series ? { series, resolvedSeriesEdition } : {}),
      googleBookIds: [...new Set([...work.googleBookIds, edition.id])],
      isbns: [...new Set([...work.isbns, ...(counts?.work?.isbns ?? []), ...getBookIsbns(edition)])],
    },
    volumeInfo: { ...edition.volumeInfo, title: displayed },
  };
}

function preferredSearchEdition(a: GoogleBookSearchItem, b: GoogleBookSearchItem) {
  if (Boolean(a.novoriWork?.resolvedSeriesEdition) !== Boolean(b.novoriWork?.resolvedSeriesEdition)) {
    return b.novoriWork?.resolvedSeriesEdition ? b : a;
  }
  const aPreferred = a.novoriWork?.preferredEdition === true;
  const bPreferred = b.novoriWork?.preferredEdition === true;
  if (aPreferred !== bPreferred) return bPreferred ? b : a;
  const hasLabel = (book: GoogleBookSearchItem) => {
    const original = book.novoriEdition?.originalTitle ?? book.volumeInfo.title ?? '';
    return stripCatalogSeriesPosition(original) !== original;
  };
  return hasLabel(a) && !hasLabel(b) ? b : a;
}

function mergeVerifiedSearchWorks(books: GoogleBookSearchItem[]) {
  const verified = new Map<number, GoogleBookSearchItem>();
  const unverified = new Map<string, GoogleBookSearchItem>();
  for (const book of books) {
    const work = book.novoriWork;
    if (!work?.hardcoverBookId) {
      unverified.set(book.id, book);
      continue;
    }
    const previous = verified.get(work.hardcoverBookId);
    if (!previous?.novoriWork) {
      verified.set(work.hardcoverBookId, book);
      continue;
    }
    const better = preferredSearchEdition(previous, book);
    const alternate = (better === book ? previous.novoriWork : work);
    verified.set(work.hardcoverBookId, {
      ...better,
      novoriWork: {
        ...better.novoriWork!,
        hardcoverUsersCount: Math.max(previous.novoriWork.hardcoverUsersCount ?? 0, work.hardcoverUsersCount ?? 0),
        hardcoverRating: better.novoriWork?.hardcoverRating ?? alternate.hardcoverRating,
        hardcoverRatingsCount: better.novoriWork?.hardcoverRatingsCount ?? alternate.hardcoverRatingsCount,
        hardcoverReviewsCount: better.novoriWork?.hardcoverReviewsCount ?? alternate.hardcoverReviewsCount,
        series: better.novoriWork?.series ?? alternate.series,
        googleBookIds: [...new Set([...previous.novoriWork.googleBookIds, ...work.googleBookIds])],
        isbns: [...new Set([...previous.novoriWork.isbns, ...work.isbns])],
      },
    });
  }

  const knownEditions = new Set([...verified.values()].flatMap(book => book.novoriWork?.googleBookIds ?? [book.id]));
  return [
    ...verified.values(),
    ...[...unverified.values()].filter(book => !knownEditions.has(book.id)),
  ];
}

function resultProductTier(book: GoogleBookSearchItem, collectionRequested: boolean) {
  const tier = searchProductTier(book);
  return collectionRequested && tier === 2 ? -1 : tier;
}

/** Keep newly loaded single books above collections from earlier pages. */
export function prioritizeBookSearchProducts(books: GoogleBookSearchItem[], query: string) {
  const collectionRequested = hasCollectionSearchIntent(normalizeTitle(query));
  return [...books].sort((a, b) => resultProductTier(a, collectionRequested) - resultProductTier(b, collectionRequested));
}

export function mergeBookSearchPages(
  books: GoogleBookSearchItem[],
  more: GoogleBookSearchItem[],
  query: string,
  mode?: 'author',
) {
  const page = searchPages.get(searchPagesKey(query, mode));
  if (mode === 'author' || page?.author) {
    return sortAuthorSearchResults(mergeVerifiedSearchWorks([...books, ...more]), query, mode === 'author' || page?.exactAuthor === true);
  }
  const combined = [...books, ...more];
  const keyOf = (book: GoogleBookSearchItem) => book.novoriWork?.key ?? book.id;
  const selected = new Map(mergeVerifiedSearchWorks(combined)
    .filter(book => book.novoriWork?.hardcoverBookId).map(book => [keyOf(book), book]));
  const verifiedIds = new Set([...selected.values()].flatMap(book => book.novoriWork?.googleBookIds ?? []));
  const seen = new Set<string>();
  const rows = combined.flatMap(book => {
    if (!book.novoriWork?.hardcoverBookId && verifiedIds.has(book.id)) return [];
    const key = keyOf(book);
    if (seen.has(key)) return [];
    seen.add(key);
    return [selected.get(key) ?? book];
  });
  return prioritizeBookSearchProducts(rows, query);
}

function sortTitleSearchResults(
  books:
    GoogleBookSearchItem[],
  searchTerm: string,
  hardcoverPopularity: Record<
    string,
    {
      usersCount: number;
      rating: number | null;
    }
  >
) {
  const normalizedQuery =
    normalizeTitle(
      searchTerm
    );

  const collectionRequested = hasCollectionSearchIntent(normalizedQuery);
  return [
    ...books,
  ].sort(
    (
      a,
      b
    ) => {
      const tierDifference = resultProductTier(a, collectionRequested) - resultProductTier(b, collectionRequested);
      if (tierDifference) return tierDifference;
      if (!/\b(?:graphic|comic|manga)\b/i.test(searchTerm)) {
        const adaptationDifference = Number(isGraphicAdaptation(a)) - Number(isGraphicAdaptation(b));
        if (adaptationDifference) return adaptationDifference;
      }
      const popularityDifference = compareBookPopularity(a, b, hardcoverPopularity);
      if (popularityDifference) return popularityDifference;
      const relevanceDifference =
        getTitleSearchRelevance(
          b,
          normalizedQuery
        ) -
        getTitleSearchRelevance(
          a,
          normalizedQuery
        );

      if (
        relevanceDifference !==
        0
      ) {
        return relevanceDifference;
      }

      // Only break otherwise equal popularity/relevance ties with usable art;
      // never let an image beat a more popular verified work.
      const hasCover = (book: GoogleBookSearchItem) => Boolean(
        book.novoriWork?.canonicalCoverUrl || getBookCoverPlan({imageLinks:book.volumeInfo.imageLinks}).primaryUrl
      );
      const coverDifference = Number(hasCover(b)) - Number(hasCover(a));
      return coverDifference || a.id.localeCompare(b.id);
    }
  );
}

function sortAuthorSearchResults(
  books: GoogleBookSearchItem[],
  searchTerm: string,
  exactAuthor: boolean,
) {
  const query = normalizeTitle(searchTerm);
  return books.map(book => ({ book, relevance: getAuthorSearchRelevance(book, query) }))
    .filter(row => row.relevance >= (exactAuthor ? 400 : 1))
    .sort((a, b) => searchProductTier(a.book) - searchProductTier(b.book) ||
      compareBookPopularity(a.book, b.book, {}) || b.relevance - a.relevance || a.book.id.localeCompare(b.book.id))
    .map(row => row.book);
}

function getCanonicalWorkTitle(
  value?: string
) {
  if (
    !value
  ) {
    return '';
  }

  let raw =
    value
      .normalize('NFKD')
      .replace(
        /[\u0300-\u036f]/g,
        ''
      )
      .trim();

  if (/\b(?:graphic novel|graphic adaptation|comic adaptation|manga adaptation)\b/i.test(raw)) return normalizeTitle(raw);

  // Remove bracketed/parenthetical edition and series labels.
  raw =
    raw.replace(
      /\s*[\[(][^\])]*(?:edition|collector|deluxe|special|exclusive|anniversary|movie tie|tv tie|paperback|hardcover|mass market|large print|book\s*\d+|volume\s*\d+|vol\.?\s*\d+|series|#\s*\d+|,\s*\d+)[^\])]*[\])]/gi,
      ''
    );

  // Strip common edition/marketing suffixes after a colon/dash while
  // preserving meaningful subtitles. The sequel/prequel pattern is kept
  // deliberately narrow so ordinary subtitles are not collapsed.
  raw =
    raw.replace(
      /\s*[:\-–—]\s*(?:(?:limited\s+)?(?:special|deluxe|collector'?s|collectors|anniversary|exclusive)\s+edition(?:\s+(?:hardcover|hardback|paperback))?(?:\s*[:\-–—]\s*(?:a novel|the novel|(?:the\s+)?(?:sunday times|new york times) bestseller))?|a novel|the novel|movie tie[- ]?in edition|tv tie[- ]?in edition|hardcover edition|hardback edition|paperback edition|mass market paperback|large print edition|(?:an?\s+|the\s+)?(?:(?:gma|good morning america|reese'?s|oprah'?s|read with jenna)\s+)?book club (?:pick|selection)|(?:the\s+)?(?:gripping|thrilling|stunning|bestselling|best-selling|highly anticipated|must-read)\s+(?:sequel|prequel)\s+to\b.*|.*(?:series|book\s*\d+|volume\s*\d+|vol\.?\s*\d+|#\s*\d+).*)$/i,
      ''
    );

  let title =
    normalizeTitle(
      raw
    );

  title =
    title
      .replace(
        /\s+(?:revised(?:\s+and)?\s+updated)(?:\s+edition)?$/i,
        ''
      )
      .replace(
        /\s+(?:(?:\d+)(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+anniversary\b.*$/i,
        ''
      )
      .trim();

  const removableSuffixes = [
    ' limited edition',
    ' deluxe edition',
    ' special edition',
    ' collectors edition',
    ' collector s edition',
    ' exclusive edition',
    ' anniversary edition',
    ' hardcover edition',
    ' hardback edition',
    ' paperback edition',
    ' ebook edition',
    ' kindle edition',
    ' hardcover version',
    ' hardback version',
    ' paperback version',
    ' ebook version',
    ' kindle version',
    ' international edition',
    ' movie tie in edition',
    ' tv tie in edition',
    ' mass market paperback',
    ' large print edition',
    ' uncut edition',
    ' illustrated edition',
    ' gift edition',
    ' trade paperback',
    ' revised and updated',
    ' revised updated',
    ' updated edition',
    ' revised edition',
    ' a novel',
  ];

  let changed =
    true;

  while (
    changed
  ) {
    changed =
      false;

    for (
      const suffix of
        removableSuffixes
    ) {
      if (
        title.endsWith(
          suffix
        )
      ) {
        title =
          title
            .slice(
              0,
              -suffix.length
            )
            .trim();

        changed =
          true;
      }
    }
  }

  return title;
}

function getCanonicalWorkTitleForBook(
  book: GoogleBookSearchItem
) {
  let title =
    getCanonicalWorkTitle(
      book.volumeInfo.title
    );

  const primaryAuthor =
    normalizeTitle(
      book.volumeInfo.authors?.[0]
    );

  if (
    title &&
    primaryAuthor
  ) {
    const authorPrefix =
      `${primaryAuthor} s `;

    if (
      title.startsWith(
        authorPrefix
      )
    ) {
      title =
        title
          .slice(
            authorPrefix.length
          )
          .trim();
    }
  }

  return title;
}

function getEditionLocaleScore(
  book: GoogleBookSearchItem
) {
  const language =
    (
      book.volumeInfo
        .language ??
      ''
    )
      .trim()
      .toLowerCase();

  const country =
    (
      book.saleInfo
        ?.country ??
      ''
    )
      .trim()
      .toUpperCase();

  let score =
    0;

  if (
    language ===
      'en' ||
    language ===
      'eng' ||
    language.startsWith(
      'en-'
    )
  ) {
    score +=
      100;
  }

  if (
    country ===
      'US'
  ) {
    score +=
      50;
  }

  return score;
}

function isEligibleAlternateEdition(
  book: GoogleBookSearchItem
) {
  const language =
    (
      book.volumeInfo
        .language ??
      ''
    )
      .trim()
      .toLowerCase();

  const country =
    (
      book.saleInfo
        ?.country ??
      ''
    )
      .trim()
      .toUpperCase();

  const explicitlyEnglish =
    language ===
      'en' ||
    language ===
      'eng' ||
    language.startsWith(
      'en-'
    );

  const explicitlyNonEnglish =
    Boolean(
      language
    ) &&
    !explicitlyEnglish;

  // A US storefront entry is not proof that the edition is English.
  // Never borrow artwork from an edition Google explicitly identifies
  // as non-English, even when it is sold in the US.
  if (
    explicitlyNonEnglish
  ) {
    return false;
  }

  return (
    explicitlyEnglish ||
    (
      !language &&
      country ===
        'US'
    )
  );
}

function getGoogleCoverTier(
  imageLinks:
    | GoogleBookSearchItem[
        'volumeInfo'
      ]['imageLinks']
    | undefined
) {
  if (
    imageLinks?.extraLarge
  ) {
    return 6;
  }

  if (
    imageLinks?.large
  ) {
    return 5;
  }

  if (
    imageLinks?.medium
  ) {
    return 4;
  }

  if (
    imageLinks?.small
  ) {
    return 3;
  }

  if (
    imageLinks?.thumbnail
  ) {
    return 2;
  }

  if (
    imageLinks?.smallThumbnail
  ) {
    return 1;
  }

  return 0;
}

function getBestEligibleGoogleWorkCover(
  editions:
    GoogleBookSearchItem[]
) {
  const eligible =
    editions.filter(edition => !audioEditionPenalty(edition) || !editions.some(other => !audioEditionPenalty(other) && isEligibleAlternateEdition(other))).filter(
      isEligibleAlternateEdition
    );

  const ranked =
    eligible
      .map(
        (
          edition
        ) => ({
          edition,
          localeScore:
            getEditionLocaleScore(
              edition
            ),
          tier:
            getGoogleCoverTier(
              edition.volumeInfo
                .imageLinks
            ),
          cover:
            getBestSearchCover(
              edition.volumeInfo
                .imageLinks
            ),
        })
      )
      .filter(
        (
          candidate
        ) =>
          Boolean(
            candidate.cover
          )
      )
      .sort(
        (
          a,
          b
        ) => {
          const localeDifference =
            b.localeScore -
            a.localeScore;

          if (
            localeDifference !==
              0
          ) {
            return localeDifference;
          }

          const tierDifference = b.tier - a.tier;
          if (tierDifference !== 0) return tierDifference;
          const labelPenalty = (book: GoogleBookSearchItem) =>
            Number(Boolean(book.novoriEdition?.originalTitle && book.novoriEdition.originalTitle !== book.volumeInfo.title));
          return labelPenalty(a.edition) - labelPenalty(b.edition);
        }
      );

  return (
    ranked[0]
      ?.cover ??
    null
  );
}

function normalizeSearchCensorshipTokens(
  value?: string
) {
  if (
    !value
  ) {
    return value;
  }

  // Preserve the fact that a word was intentionally censored before
  // punctuation normalization erases the symbols. This stays generic:
  // F*ck, S#it, #@%!, etc. become the same search-only placeholder.
  return value.replace(
    /(?:[A-Za-z]+[*#@%]+[A-Za-z]+|[A-Za-z]+[*#@%]{2,}|[*#@%]{2,}[A-Za-z]+|[*#@%!]{2,})/g,
    ' censoredtoken '
  );
}

function getSearchWorkIdentityTitle(
  book: GoogleBookSearchItem
) {
  const titleForIdentity =
    normalizeSearchCensorshipTokens(
      book.volumeInfo.title
    )
      ?.replace(
        /\s*\([A-Z0-9]+(?:-[A-Z0-9]+)+\)\s*$/,
        ''
      );

  const identityBook:
    GoogleBookSearchItem = {
      ...book,
      volumeInfo: {
        ...book.volumeInfo,
        title:
          titleForIdentity,
      },
    };

  let title =
    getCanonicalWorkTitleForBook(
      identityBook
    );

  // "Bleep" is another storefront-safe substitute used in otherwise
  // identical titles. Treat it as the same search-only censored token.
  title =
    title.replace(
      /\bbleep\b/g,
      'censoredtoken'
    );

  const removableSearchSuffixes = [
    ' revised and updated',
    ' revised updated',
    ' revised edition',
    ' updated edition',
    ' revised and updated edition',
  ];

  let changed =
    true;

  while (
    changed
  ) {
    changed =
      false;

    for (
      const suffix of
        removableSearchSuffixes
    ) {
      if (
        title.endsWith(
          suffix
        )
      ) {
        title =
          title
            .slice(
              0,
              -suffix.length
            )
            .trim();

        changed =
          true;
      }
    }
  }

  return stripLeadingTitleArticle(title);
}

function getSearchTitleStem(
  book: GoogleBookSearchItem
) {
  const rawTitle =
    normalizeSearchCensorshipTokens(
      book.volumeInfo.title
    ) ??
    '';

  const stem =
    rawTitle
      .split(
        /\s*(?::|\/|\s[-–—]\s)\s*/
      )[0];

  return stripLeadingTitleArticle(
    normalizeTitle(
      stem
    )
  );
}

function authorsMatchOrCandidateMissing(
  reference: GoogleBookSearchItem,
  candidate: GoogleBookSearchItem
) {
  const referenceAuthor =
    normalizeTitle(
      reference.volumeInfo
        .authors?.[0]
    );

  const candidateAuthor =
    normalizeTitle(
      candidate.volumeInfo
        .authors?.[0]
    );

  if (
    referenceAuthor
  ) {
    return (
      !candidateAuthor ||
      candidateAuthor ===
        referenceAuthor
    );
  }

  return !candidateAuthor;
}

function isLikelySameSearchWork(
  reference: GoogleBookSearchItem,
  candidate: GoogleBookSearchItem
) {
  const referenceTitle =
    getSearchWorkIdentityTitle(
      reference
    );

  const candidateTitle =
    getSearchWorkIdentityTitle(
      candidate
    );

  if (
    !referenceTitle ||
    !candidateTitle
  ) {
    return false;
  }

  const comparableReferenceTitle =
    stripLeadingTitleArticle(
      referenceTitle
    );

  const comparableCandidateTitle =
    stripLeadingTitleArticle(
      candidateTitle
    );

  if (
    comparableReferenceTitle ===
      comparableCandidateTitle
  ) {
    return authorsMatchOrCandidateMissing(
      reference,
      candidate
    );
  }

  if (
    !authorsMatchOrCandidateMissing(
      reference,
      candidate
    )
  ) {
    return false;
  }

  const referenceStem =
    getSearchTitleStem(
      reference
    );

  const candidateStem =
    getSearchTitleStem(
      candidate
    );

  // Google sometimes returns both a short title and the same title with
  // its subtitle/alternate rendering appended after a colon, dash, or slash.
  return (
    comparableReferenceTitle ===
      candidateStem ||
    comparableCandidateTitle ===
      referenceStem
  );
}

function filterEditionSearchResults(
  books:
    GoogleBookSearchItem[],
  normalizedQuery: string
) {
  if (
    hasEditionSearchIntent(
      normalizedQuery
    )
  ) {
    return books;
  }

  const primaryCandidates =
    books
      .filter(
        (
          book
        ) =>
          !isLikelyDerivativeTitle(
            book
          ) &&
          !isLikelyCollectionTitle(
            book
          ) &&
          !isLikelyEditionVariant(
            book
          ) &&
          getTitleSearchRelevance(
            book,
            normalizedQuery
          ) >= 200
      );

  if (
    primaryCandidates.length ===
      0
  ) {
    return books;
  }

  return books.filter(
    (
      book
    ) => {
      if (
        !isLikelyEditionVariant(
          book
        )
      ) {
        return true;
      }

      return !primaryCandidates.some(
        (
          primary
        ) =>
          isLikelySameSearchWork(
            primary,
            book
          )
      );
    }
  );
}

function filterNearCopySearchResults(
  books:
    GoogleBookSearchItem[],
  normalizedQuery: string
) {
  if (
    !normalizedQuery ||
    hasDerivativeSearchIntent(
      normalizedQuery
    )
  ) {
    return books;
  }

  const primaryCandidates =
    books.filter(
      (
        book
      ) =>
        !isLikelyDerivativeTitle(
          book
        ) &&
        getTitleSearchRelevance(
          book,
          normalizedQuery
        ) >= 200
    );

  if (
    primaryCandidates.length ===
      0
  ) {
    return books;
  }

  const bestPrimary =
    [...primaryCandidates]
      .sort(
        (
          a,
          b
        ) => {
          const relevanceDifference =
            getTitleSearchRelevance(
              b,
              normalizedQuery
            ) -
            getTitleSearchRelevance(
              a,
              normalizedQuery
            );

          if (
            relevanceDifference !==
              0
          ) {
            return relevanceDifference;
          }

          const authorDifference =
            Number(
              Boolean(
                b.volumeInfo
                  .authors?.[0]
              )
            ) -
            Number(
              Boolean(
                a.volumeInfo
                  .authors?.[0]
              )
            );

          if (
            authorDifference !==
              0
          ) {
            return authorDifference;
          }

          return (
            getGoogleBookPopularity(
              b
            ).ratingsCount -
            getGoogleBookPopularity(
              a
            ).ratingsCount
          );
        }
      )[0];

  const baseTitle =
    getSearchWorkIdentityTitle(
      bestPrimary
    );

  if (
    !baseTitle
  ) {
    return books;
  }

  const baseWords =
    new Set(
      baseTitle
        .split(' ')
        .filter(Boolean)
    );

  return books.filter(
    (
      book
    ) => {
      if (
        book.id ===
        bestPrimary.id
      ) {
        return true;
      }

      if (
        isLikelyDerivativeTitle(
          book
        )
      ) {
        return false;
      }

      const candidateTitle =
        getSearchWorkIdentityTitle(
          book
        );

      if (
        candidateTitle ===
        baseTitle
      ) {
        const candidateAuthor =
          normalizeTitle(
            book.volumeInfo
              .authors?.[0]
          );

        const primaryAuthor =
          normalizeTitle(
            bestPrimary.volumeInfo
              .authors?.[0]
          );

        // When Google returns the exact same work twice, prefer the
        // complete record over an otherwise identical unknown-author row.
        if (
          primaryAuthor &&
          !candidateAuthor
        ) {
          return false;
        }

        return true;
      }

      const candidateWords =
        candidateTitle
          .split(' ')
          .filter(Boolean);

      const sharedWords =
        candidateWords.filter(
          (
            word
          ) =>
            baseWords.has(
              word
            )
        ).length;

      const overlap =
        baseWords.size >
          0
          ? sharedWords /
            baseWords.size
          : 0;

      // Keep legitimate same/similar titles by different known authors.
      // Derivatives, collections, and edition variants are classified
      // separately before this stage.
      void overlap;

      return true;
    }
  );
}

function getSearchEditionVariantPenalty(
  book: GoogleBookSearchItem
) {
  return isLikelyEditionVariant(
    book
  )
    ? 1
    : 0;
}

// ISBNdb and Hardcover can omit language and storefront information. Keep
// an exact reading-edition hit without changing alternate-cover eligibility.
function isExactProviderMatchWithUnknownLanguage(book: GoogleBookSearchItem, query: string) {
  const language = book.volumeInfo.language?.trim();
  const { provider, isbn13 } = book.source ?? {};
  if (language && !/^(?:und|unknown|undetermined)$/i.test(language)) return false;
  if ((provider !== 'isbndb' && provider !== 'hardcover') || !isbn13 || !/^97[89]\d{10}$/.test(isbn13)) return false;
  const checksum = [...isbn13].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0);
  return checksum % 10 === 0 && canResolveCatalogWork(book) && getTitleSearchRelevance(book, query) === 400;
}

function collapseDuplicateEditions(
  books:
    GoogleBookSearchItem[],
  searchTerm: string,
  hardcoverPopularity: Record<
    string,
    {
      usersCount: number;
      rating: number | null;
    }
  > = {},
  preferPlainAuthorTitle = false,
) {
  const normalizedQuery =
    normalizeTitle(
      searchTerm
    );

  const candidates = books.filter(book => isEligibleAlternateEdition(book) ||
    isExactProviderMatchWithUnknownLanguage(book, normalizedQuery));

  const exactIdentityKeys =
    new Set(
      candidates.map(
        (
          book
        ) => {
          const title =
            getSearchWorkIdentityTitle(
              book
            );

          const author =
            normalizeTitle(
              book.volumeInfo
                .authors?.[0]
            );

          return `${title}::${author}`;
        }
      )
    );

  const groups =
    new Map<
      string,
      GoogleBookSearchItem[]
    >();

  for (
    const book of
      candidates
  ) {
    let canonicalTitle =
      getSearchWorkIdentityTitle(
        book
      );

    const primaryAuthor =
      normalizeTitle(
        book.volumeInfo.authors?.[0]
      );

    if (
      !canonicalTitle
    ) {
      continue;
    }

    const titleStem =
      getSearchTitleStem(
        book
      );

    if (
      !preferPlainAuthorTitle && !isGraphicAdaptation(book) &&
      titleStem &&
      titleStem !==
        canonicalTitle &&
      exactIdentityKeys.has(
        `${titleStem}::${primaryAuthor}`
      )
    ) {
      canonicalTitle =
        titleStem;
    }

    const identity =
      `${searchProductTier(book)}::${canonicalTitle}::${primaryAuthor}`;

    const existing =
      groups.get(
        identity
      ) ?? [];

    existing.push(
      book
    );

    groups.set(
      identity,
      existing
    );
  }

  const representativeBooks =
    Array.from(
      groups.values()
    ).map(
      (
        group
      ) => {
        const sorted =
          [...group].sort(
            (
              a,
              b
            ) => {
              const formatDifference = audioEditionPenalty(a) - audioEditionPenalty(b);
              if (formatDifference !== 0) return formatDifference;

              // Prefer the plain-title record to normalized marketing/edition labels.
              const titleLabelPenalty = (book: GoogleBookSearchItem) => Number(
                (preferPlainAuthorTitle && seriesSearchTitle(book) !== book.volumeInfo.title) ||
                Boolean(book.novoriEdition?.originalTitle && cleanCatalogBookTitle(book.novoriEdition.originalTitle) !== book.novoriEdition.originalTitle)
              );
              const titleLabelDifference = titleLabelPenalty(a) - titleLabelPenalty(b);
              if (titleLabelDifference !== 0) return titleLabelDifference;

              const editionVariantDifference =
                getSearchEditionVariantPenalty(
                  a
                ) -
                getSearchEditionVariantPenalty(
                  b
                );

              if (
                editionVariantDifference !==
                  0
              ) {
                return editionVariantDifference;
              }

              const aExact =
                stripLeadingTitleArticle(
                  normalizeTitle(
                    a.volumeInfo.title
                  )
                ) ===
                stripLeadingTitleArticle(
                  normalizedQuery
                )
                  ? 1
                  : 0;

              const bExact =
                stripLeadingTitleArticle(
                  normalizeTitle(
                    b.volumeInfo.title
                  )
                ) ===
                stripLeadingTitleArticle(
                  normalizedQuery
                )
                  ? 1
                  : 0;

              if (
                bExact !==
                aExact
              ) {
                return (
                  bExact -
                  aExact
                );
              }

              const localeDifference =
                getEditionLocaleScore(
                  b
                ) -
                getEditionLocaleScore(
                  a
                );

              if (
                localeDifference !==
                  0
              ) {
                return localeDifference;
              }

              // A complete edition should beat a same-work record lacking a
              // publication date, independent of the query's leading article.
              const dateDifference = Number(Boolean(validPublicationDate(b.volumeInfo.publishedDate))) -
                Number(Boolean(validPublicationDate(a.volumeInfo.publishedDate)));
              if (dateDifference !== 0) return dateDifference;

              const aHardcover =
                hardcoverPopularity[
                  a.id
                ];

              const bHardcover =
                hardcoverPopularity[
                  b.id
                ];

              const hardcoverUserDifference =
                (
                  bHardcover?.usersCount ??
                  0
                ) -
                (
                  aHardcover?.usersCount ??
                  0
                );

              if (
                hardcoverUserDifference !==
                0
              ) {
                return hardcoverUserDifference;
              }

              const aGoogle =
                getGoogleBookPopularity(
                  a
                );

              const bGoogle =
                getGoogleBookPopularity(
                  b
                );

              if (
                bGoogle.ratingsCount !==
                aGoogle.ratingsCount
              ) {
                return (
                  bGoogle.ratingsCount -
                  aGoogle.ratingsCount
                );
              }

              const aHasCover =
                a.volumeInfo.imageLinks
                  ?.thumbnail
                  ? 1
                  : 0;

              const bHasCover =
                b.volumeInfo.imageLinks
                  ?.thumbnail
                  ? 1
                  : 0;

              return (
                bHasCover -
                aHasCover || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
              );
            }
          );

        const representative =
          sorted[0];

        const canonicalTitle =
          getSearchWorkIdentityTitle(
            representative
          );

        const primaryAuthor =
          normalizeTitle(
            representative.volumeInfo
              .authors?.[0]
          );

        const isbns =
          Array.from(
            new Set(
              group.flatMap(
                (
                  book
                ) =>
                  getBookIsbns(
                    book
                  )
              )
            )
          );

        representative.novoriWork = {
          key:
            `${canonicalTitle}::${primaryAuthor}${searchProductTier(representative) ? "::supplement" : ""}`,
          canonicalTitle,
          primaryAuthor,
          hardcoverReviewsCount: representative.novoriCatalog?.reviewsCount ?? null,
          googleBookIds:
            group.map(
              (
                book
              ) =>
                book.id
            ),
          isbns,
        };

        return fillMissingBookSynopsis(representative, sorted);
      }
    );

  return representativeBooks;
}

function mergeGoogleBookResults(
  ...groups:
    GoogleBookSearchItem[][]
) {
  const byId =
    new Map<
      string,
      GoogleBookSearchItem
    >();

  for (
    const group of groups
  ) {
    for (
      const book of group
    ) {
      if (
        !byId.has(
          book.id
        )
      ) {
        byId.set(
          book.id,
          book
        );
      }
    }
  }

  return Array.from(
    byId.values()
  );
}

function secureGoogleBooksImageUrl(
  url?: string
) {
  return url?.replace(
    'http://',
    'https://'
  );
}

function getGoogleBooksImageParam(
  url: string,
  key: string
) {
  const match =
    url.match(
      new RegExp(
        `[?&]${key}=([^&]+)`,
        'i'
      )
    );

  return match?.[1]
    ? decodeURIComponent(
        match[1]
      )
    : null;
}

function isSameGoogleBooksCover(
  referenceUrl: string,
  candidateUrl: string
) {
  const reference =
    secureGoogleBooksImageUrl(
      referenceUrl
    );

  const candidate =
    secureGoogleBooksImageUrl(
      candidateUrl
    );

  if (
    !reference ||
    !candidate
  ) {
    return false;
  }

  const referenceId =
    getGoogleBooksImageParam(
      reference,
      'id'
    );

  const candidateId =
    getGoogleBooksImageParam(
      candidate,
      'id'
    );

  if (
    referenceId &&
    candidateId &&
    referenceId !==
      candidateId
  ) {
    return false;
  }

  const referencePrintSec =
    getGoogleBooksImageParam(
      reference,
      'printsec'
    );

  const candidatePrintSec =
    getGoogleBooksImageParam(
      candidate,
      'printsec'
    );

  if (
    referencePrintSec &&
    candidatePrintSec &&
    referencePrintSec !==
      candidatePrintSec
  ) {
    return false;
  }

  if (
    referencePrintSec ===
      'frontcover' &&
    candidatePrintSec &&
    candidatePrintSec !==
      'frontcover'
  ) {
    return false;
  }

  if (
    referenceId &&
    candidateId
  ) {
    return true;
  }

  return (
    reference.split(
      '?'
    )[0] ===
    candidate.split(
      '?'
    )[0]
  );
}

export function getBestSearchCover(imageLinks: GoogleBookSearchItem['volumeInfo']['imageLinks']) {
  return getBookCoverPlan({ imageLinks }).primaryUrl ?? undefined;
}

function getAmbiguousTitleBooks(books: GoogleBookSearchItem[]) {
  const groups = new Map<string, GoogleBookSearchItem[]>();
  for (const book of books) {
    const title = getCanonicalWorkTitleForBook(book);
    const author = normalizeTitle(book.volumeInfo.authors?.[0]);
    if (!title || !author) continue;
    const group = groups.get(title) ?? [];
    group.push(book);
    groups.set(title, group);
  }
  return [...groups.values()].filter(group =>
    new Set(group.map(book => normalizeTitle(book.volumeInfo.authors?.[0]))).size > 1
  ).flat();
}

const searchQueryKey = (term: string) => term.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
export const BOOK_SEARCH_PAGE_SIZE = 40;
const searchPagesKey = (term: string, mode?: 'author') => `${mode ?? 'auto'}:${searchQueryKey(term)}`;
const searchPages = new Map<string, { total: number; author: boolean; exactAuthor: boolean }>();
export function hasMoreBookSearchResults(term: string, startIndex: number, mode?: 'author') {
  const total = searchPages.get(searchPagesKey(term, mode))?.total ?? 0;
  return startIndex <= 1000 && startIndex < total;
}

const readCompletedSearch = createBookReadCache<GoogleBookSearchItem[]>();
type SearchOpeningCandidates = {
  books: GoogleBookSearchItem[];
  awaitingCoverIds: ReadonlySet<string>;
};
const pendingOpenableEditions = new Map<string, Promise<SearchOpeningCandidates | undefined>>();

const completedSearchKey = (term: string, offset: number, mode?: 'author') =>
  `${searchPagesKey(term, mode)}:${offset}`;

function bookSearchTerm(value: string, mode?: 'author') {
  const isbn = !mode && /^(?:isbn[:\s]*)?[\dXx -]+$/i.test(value.trim()) ? normalizeSearchIsbn(value) : null;
  return isbn ?? value;
}

export function peekNovoriBookSearch(title: string) {
  return readCompletedSearch.peek(completedSearchKey(bookSearchTerm(title), 0));
}

function needsSeriesVerification(book: GoogleBookSearchItem) {
  if (!canResolveCatalogWork(book) || book.novoriWork?.series || book.novoriWork?.preferredEdition) return false;
  const title = book.novoriEdition?.originalTitle ?? book.volumeInfo.title ?? '';
  return stripCatalogSeriesPosition(title) !== title;
}

function previewSearchWork(book: GoogleBookSearchItem, pendingKey?: string): GoogleBookSearchItem {
  const verifySeries = needsSeriesVerification(book);
  if (!pendingKey && !verifySeries) return book;
  const originalTitle = book.volumeInfo.title;
  const title = verifySeries ? seriesSearchTitle(book) : originalTitle;
  return {
    ...book,
    novoriSearch: { ...(pendingKey ? {pendingKey} : {}), ...(verifySeries ? {verifySeries: true} : {}) },
    ...(originalTitle && title !== originalTitle ? {
      novoriEdition: { ...book.novoriEdition, originalTitle:book.novoriEdition?.originalTitle ?? originalTitle },
      volumeInfo: { ...book.volumeInfo, title },
    } : {}),
  };
}

// Early cards share the search already in progress. They cannot open or
// attach a different printing while the known work is still being matched.
export async function resolvePendingSearchBook(book: GoogleBookSearchItem) {
  const key = book.novoriSearch?.pendingKey;
  if (!key) return book;
  const pending = readCompletedSearch.pending(key);
  const findEdition = (rows?: GoogleBookSearchItem[]) =>
    rows?.find(row => row.id === book.id) ?? rows?.find(row => searchBookIncludesEdition(row, book.id));
  const completed = findEdition(readCompletedSearch.peek(key));
  if (completed) return completed;

  const candidates = await pendingOpenableEditions.get(key);
  if (candidates) {
    const edition = findEdition(candidates.books);
    if (edition && !candidates.awaitingCoverIds.has(edition.id)) return edition;
  }

  const resolved = findEdition(await pending);
  return resolved ?? { ...book, novoriSearch: book.novoriSearch?.verifySeries ? { verifySeries:true as const } : undefined };
}


export function searchNovoriBooks(searchTerm: string, startIndex = 0, options: {mode?: 'author'; onProgress?: (books: GoogleBookSearchItem[]) => void} = {}) {
  const term = bookSearchTerm(searchTerm, options.mode);
  const key = completedSearchKey(term, startIndex, options.mode);
  return readCompletedSearch(key, async publish => {
    let publishOpenable: (candidates?: SearchOpeningCandidates) => void = () => {};
    const openable = new Promise<SearchOpeningCandidates | undefined>(resolve => { publishOpenable = resolve; });
    pendingOpenableEditions.set(key, openable);
    try {
      return await loadNovoriBooks(term, startIndex, options.mode, publish, false, publishOpenable);
    } finally {
      publishOpenable();
      if (pendingOpenableEditions.get(key) === openable) pendingOpenableEditions.delete(key);
    }
  }, rows => !incompleteSearchResults.has(rows), options.onProgress);
}

// Internal book lookups can reuse a visible search without requesting ratings for its neighbors.
export function searchNovoriBookWorkMetadata(title: string) {
  const cached = peekNovoriBookSearch(title);
  if (cached) return Promise.resolve(cached);
  return readCompletedSearch(`metadata:${searchQueryKey(title)}`,
    () => loadNovoriBooks(title, 0, undefined, undefined, true));
}

async function loadNovoriBooks(
  searchTerm: string,
  startIndex = 0,
  mode?: 'author',
  onProgress?: (books: GoogleBookSearchItem[]) => void,
  metadataOnly = false,
  publishOpenable?: (candidates: SearchOpeningCandidates) => void,
) {
  const startedAt = Date.now();
  const timing = (stage: string) => { if (typeof __DEV__ !== 'undefined' && __DEV__) console.info('[Novori book search timing]', { stage, elapsedMs: Date.now() - startedAt, startIndex }); };
  const pagesKey = searchPagesKey(searchTerm, mode);
  const priorPage = startIndex > 0 ? searchPages.get(pagesKey) : undefined;
  const authorMode = mode === 'author' || priorPage?.author === true;
  const response = await fetchSharedGoogleBooksSearch(
    mode === 'author' ? `inauthor:"${searchTerm.trim()}"` : searchTerm, startIndex,
  );

  if (
    !response.ok ||
    !response.data
  ) {
    throw new Error(
      `Book search failed: ${response.status}`
    );
  }

  timing('provider-results');
  let initialResults: GoogleBookSearchItem[] =
    (response.data.items ?? []).map(normalizeIsbnDbEdition).map(book => ({ ...book, volumeInfo: { ...book.volumeInfo, title: book.volumeInfo.title ? displayBookTitle(book.volumeInfo.title) : undefined } }));

  const normalizedQuery =
    normalizeTitle(
      searchTerm
    );

  // Provider searches can omit an article and return an incomplete edition.
  // Only repair exact, multiword title matches missing a valid date; ordinary
  // searches keep their existing request count and cache keys.
  const incompleteMatches = initialResults.filter(book =>
    normalizeTitle(book.volumeInfo.title) === normalizedQuery &&
    !validPublicationDate(book.volumeInfo.publishedDate));
  if (mode !== 'author' && startIndex === 0 && normalizedQuery.split(' ').length >= 3 &&
      stripLeadingTitleArticle(normalizedQuery) === normalizedQuery &&
      incompleteMatches.length > 0 &&
      !hasDerivativeSearchIntent(normalizedQuery) &&
      !hasCollectionSearchIntent(normalizedQuery) &&
      !hasEditionSearchIntent(normalizedQuery)) {
    const repairs = await Promise.all(['a', 'an', 'the'].map(async article => {
      const alternate = await fetchSharedGoogleBooksSearch(`${article} ${normalizedQuery}`).catch(() => null);
      return alternate?.ok ? (alternate.data?.items ?? []).map(normalizeIsbnDbEdition)
        .filter(candidate => validPublicationDate(candidate.volumeInfo.publishedDate) &&
          incompleteMatches.some(original =>
            getSearchWorkIdentityTitle(candidate) === getSearchWorkIdentityTitle(original) &&
            authorsMatchOrCandidateMissing(original, candidate) &&
            Boolean(candidate.volumeInfo.authors?.length))) : [];
    }));
    initialResults = [...new Map([...initialResults, ...repairs.flat()].map(book => [book.id, book])).values()];
  }

  let triedAuthorRefinement = false;
  let authorQualifiedResults = initialResults.filter(book => matchesTitleAndAuthorQuery(book, normalizedQuery));
  if (mode !== 'author' && startIndex === 0 && authorQualifiedResults.length === 0) {
    const refinement = getTitleAuthorRefinementQuery(initialResults, normalizedQuery);
    if (refinement) {
      triedAuthorRefinement = true;
      // One bounded, shared-cache-backed fallback; never discard usable results on failure.
      const refined = await fetchSharedGoogleBooksSearch(refinement).catch(() => null);
      if (refined?.ok) authorQualifiedResults = (refined.data?.items ?? []).map(normalizeIsbnDbEdition)
        .filter(book => matchesTitleAndAuthorQuery(book, normalizedQuery));
    }
  }
  if (authorQualifiedResults.length > 0) initialResults = authorQualifiedResults;

  const normalizedSearchIsbn =
    searchTerm
      .replace(
        /[^0-9Xx]/g,
        ''
      )
      .toUpperCase();

  const looksLikeIsbnSearch =
    /^(?:[0-9]{9}[0-9X]|[0-9]{13})$/.test(
      normalizedSearchIsbn
    );

  if (looksLikeIsbnSearch) {
    const isbn = normalizeSearchIsbn(normalizedSearchIsbn);
    initialResults = initialResults.filter(book => getBookIsbns(book).some(value => normalizeSearchIsbn(value) === isbn));
  }

  // If the catalog found no reliable title or author match, retry at most two
  // distinctive title words. Require an ordered close match before admitting a hit.
  const queryAnchors = [...new Set(normalizedQuery.split(' ').filter(isDistinctiveTitleWord))];
  if (!triedAuthorRefinement && !looksLikeIsbnSearch && !mode && startIndex === 0 && queryAnchors.length >= 2 &&
      !hasCollectionSearchIntent(normalizedQuery) && !hasDerivativeSearchIntent(normalizedQuery) &&
      !hasEditionSearchIntent(normalizedQuery) && !initialResults.some(book =>
        getTitleSearchRelevance(book, normalizedQuery) >= 95 || getAuthorSearchRelevance(book,normalizedQuery) >= 100)) {
    const anchors = [...queryAnchors].sort((a,b)=>b.length-a.length).slice(0,2);
    const recovered = await Promise.all(anchors.map(async anchor => {
      const alternate = await fetchSharedGoogleBooksSearch(anchor).catch(()=>null);
      return (alternate?.ok ? alternate.data?.items ?? [] : []).map(normalizeIsbnDbEdition).filter(book =>
        matchesOneMisspelledTitleWord(normalizedQuery, normalizeTitle(book.volumeInfo.title)) ||
        matchesOneMisspelledTitleWord(normalizedQuery, getCanonicalWorkTitleForBook(book)));
    }));
    const closeMatches = recovered.flat();
    if (closeMatches.length) initialResults = [...new Map(closeMatches.map(book=>[book.id,book])).values()];
  }

  let strongestTitleMatch =
    Math.max(
      0,
      ...initialResults.map(
        (
          book
        ) =>
          getTitleSearchRelevance(
            book,
            normalizedQuery
          )
      )
    );

  let strongestAuthorMatch =
    Math.max(
      0,
      ...initialResults.map(
        (
          book
        ) =>
          getAuthorSearchRelevance(
            book,
            normalizedQuery
          )
      )
    );

  const looksLikeAuthorSearch = authorMode ||
    (priorPage === undefined && !looksLikeIsbnSearch && strongestAuthorMatch > strongestTitleMatch);
  const exactAuthor = mode === 'author' || priorPage?.exactAuthor === true || strongestAuthorMatch === 400;
  if (!metadataOnly) {
    searchPages.set(pagesKey, {
      total: response.data.totalItems ?? startIndex + (response.data.items?.length ?? 0),
      author: looksLikeAuthorSearch,
      exactAuthor,
    });
    while (searchPages.size > 150) searchPages.delete(searchPages.keys().next().value!);
  }

  if (
    initialResults.length ===
    0
  ) {
    return [];
  }

  const relevantResults =
    looksLikeAuthorSearch ||
    looksLikeIsbnSearch
      ? initialResults.filter(book => !audioEditionPenalty(book))
      : initialResults.filter(
          (
            book
          ) =>
            getTitleSearchRelevance(
              book,
              normalizedQuery
            ) >
            0
        );

  const exactTitleFilteredResults =
    looksLikeAuthorSearch ||
    looksLikeIsbnSearch
      ? relevantResults
      : filterExactTitleSearchNoise(
          relevantResults,
          normalizedQuery
        );

  const qualityFilteredResults =
    looksLikeAuthorSearch ||
    looksLikeIsbnSearch
      ? exactTitleFilteredResults
      : filterNearCopySearchResults(
          filterEditionSearchResults(
            filterCollectionSearchResults(
              filterDerivativeSearchResults(
                filterLocaleNoise(
                  exactTitleFilteredResults,
                  searchTerm
                ),
                normalizedQuery
              ),
              normalizedQuery
            ),
            normalizedQuery
          ),
          normalizedQuery
        );

  // Preserve relevant English companion products below the ordinary books.
  const supplements = looksLikeIsbnSearch ? [] : filterLocaleNoise(relevantResults, searchTerm)
    .filter(book => searchProductTier(book) > 0 && !qualityFilteredResults.some(row => row.id === book.id));
  const rankedResults = [...qualityFilteredResults, ...supplements].filter(book => !audioEditionPenalty(book));
  const sorted =
    looksLikeAuthorSearch
      ? sortAuthorSearchResults(rankedResults, searchTerm, exactAuthor)
      : sortTitleSearchResults(
          rankedResults,
          searchTerm,
          {}
        );

  const collapsed = collapseDuplicateEditions(sorted, searchTerm, {}, looksLikeAuthorSearch);

  if (metadataOnly) return collapsed;

  const resolveWorks = !looksLikeIsbnSearch && (looksLikeAuthorSearch ||
    (!hasEditionSearchIntent(normalizedQuery) && !hasDerivativeSearchIntent(normalizedQuery) && !hasCollectionSearchIntent(normalizedQuery)));
  for (const book of collapsed) {
    if (book.novoriWork) book.novoriWork.canonicalCoverUrl = getBestEligibleGoogleWorkCover([book]);
  }
  const pendingKey = completedSearchKey(searchTerm, startIndex, mode);
  if (onProgress && collapsed.length) {
    // Use locally available artwork. The catalog cover and popularity
    // requests can update these cards independently of the first paint.
    onProgress(collapsed.map(book => resolveWorks && canResolveCatalogWork(book) ? previewSearchWork(book, pendingKey) : book));
    timing('first-results');
  }

  const coverSeeds = resolveWorks ? collapsed.filter(book => !needsSeriesVerification(book)) : collapsed;
  const initialCovers = attachCatalogSearchCovers(coverSeeds);
  const { popularity, catalogEditions, complete } = await getHardcoverPopularity(collapsed, true, resolveWorks);
  await initialCovers;
  for (const book of collapsed) {
    const counts = popularity[book.id];
    if (!book.novoriWork) continue;
    book.novoriWork = {...book.novoriWork,
      hardcoverUsersCount: counts?.usersCount ?? book.novoriWork.hardcoverUsersCount ?? null,
      hardcoverRating: counts?.rating ?? book.novoriWork.hardcoverRating ?? null,
      hardcoverRatingsCount: counts?.ratingsCount ?? book.novoriWork.hardcoverRatingsCount ?? null,
      hardcoverReviewsCount: counts?.reviewsCount ?? book.novoriWork.hardcoverReviewsCount ?? null,
    };
  }

  const books = resolveWorks ? mergeVerifiedSearchWorks(collapsed.map(book =>
    applySearchWork(book, popularity[book.id], catalogEditions[book.id], looksLikeAuthorSearch))) : collapsed;
  const ranked = looksLikeAuthorSearch
    ? sortAuthorSearchResults(books, searchTerm, exactAuthor)
    : sortTitleSearchResults(books, searchTerm, resolveWorks ? {} : popularity);
  const results = resolveWorks ? ranked.map(book => previewSearchWork(book)) : ranked;

  if (resolveWorks) {
    const coveredIds = new Set(coverSeeds.map(book => book.id));
    const remaining = results.filter(book => !coveredIds.has(book.id) &&
      (!book.novoriWork?.series || book.novoriWork.resolvedSeriesEdition));
    for (const book of remaining) {
      if (book.novoriWork) book.novoriWork.canonicalCoverUrl = getBestEligibleGoogleWorkCover([book]);
    }
    if (remaining.length && publishOpenable) {
      // Match the same ranked edition as the final results before checking its cover.
      publishOpenable({ books: results, awaitingCoverIds: new Set(remaining.map(book => book.id)) });
    }
    await attachCatalogSearchCovers(remaining);
    bookWorkDetails.rememberVerified(results);
  }
  timing('catalog-covers-ready');
  if (!looksLikeAuthorSearch) bookWorkDetails.remember(searchTerm, results);
  timing('ratings-ready');
  if (!complete) incompleteSearchResults.add(results);
  return results;
}

function normalizeSearchIsbn(input: string) {
  const isbn = input.replace(/[^0-9Xx]/g,'').toUpperCase();
  if (/^\d{9}[\dX]$/.test(isbn)) {
   const base = '978'+isbn.slice(0,9);
   const sum = [...base].reduce((total,digit,index)=>total+Number(digit)*(index%2?3:1),0);
   return base+((10-sum%10)%10);
  }
  return /^\d{13}$/.test(isbn) ? isbn : null;
}


/** Exact ISBN selection uses the common search result path, never the first
 * unrelated provider hit. ISBN-10 and its 978 ISBN-13 form are equivalent. */
export async function searchNovoriBookByIsbn(value: string) {
 const isbn = normalizeSearchIsbn(value);
 if (!isbn) return null;
 const rows = await searchNovoriBooks(isbn);
 return rows.find(book => getBookIsbns(book).some(candidate => normalizeSearchIsbn(candidate) === isbn)) ?? null;
}

export type AuthorBookResult = {
  book: GoogleBookSearchItem;
  usersCount: number;
  ratingsCount: number | null;
  reviewsCount: number | null;
  rating: number | null;
};

export function compareAuthorBookPopularity(a: AuthorBookResult, b: AuthorBookResult) {
  return b.usersCount - a.usersCount || (b.reviewsCount ?? 0) - (a.reviewsCount ?? 0)
    || a.book.id.localeCompare(b.book.id);
}

type AuthorBookExclusion = { excludeGoogleBookId?: string | null; excludeTitle?: string | null };

export function authorBookResults(books: GoogleBookSearchItem[], options?: AuthorBookExclusion): AuthorBookResult[] {
  const excludedTitle = getCanonicalWorkTitle(stripCatalogSeriesPosition(options?.excludeTitle ?? ''));
  return books.filter(book => {
    const excludedId = options?.excludeGoogleBookId;
    if (excludedId && (book.id === excludedId || book.novoriWork?.googleBookIds.includes(excludedId))) return false;
    return !excludedTitle || getCanonicalWorkTitleForBook(book) !== excludedTitle;
  }).map(book => ({
    book,
    usersCount: book.novoriWork?.hardcoverUsersCount ?? 0,
    ratingsCount: book.novoriWork?.hardcoverRatingsCount ?? null,
    reviewsCount: book.novoriWork?.hardcoverReviewsCount ?? null,
    rating: book.novoriWork?.hardcoverRating ?? null,
  }));
}

export async function searchAuthorBooks(
  authorName: string,
  options?: AuthorBookExclusion & { onProgress?: (results: AuthorBookResult[]) => void },
): Promise<AuthorBookResult[]> {
  const name = authorName.trim();
  if (!name) return [];
  const results = authorBookResults(await searchNovoriBooks(name, 0, {mode: 'author'}), options);
  options?.onProgress?.(results);
  return results;
}

export type ResolvedGoogleBookRating = {
  averageRating: number;
  ratingsCount: number;
  volumeId: string;
};

function titlesRepresentSameWork(
  a?: string | null,
  b?: string | null
) {
  const left =
    getCanonicalWorkTitle(
      a ?? undefined
    );

  const right =
    getCanonicalWorkTitle(
      b ?? undefined
    );

  if (
    !left ||
    !right
  ) {
    return false;
  }

  return (
    left ===
      right ||
    left.startsWith(
      `${right} `
    ) ||
    right.startsWith(
      `${left} `
    )
  );
}

function authorsRepresentSameWork(
  expectedAuthors:
    string[],
  candidateAuthors:
    string[]
) {
  if (
    expectedAuthors.length ===
      0 ||
    candidateAuthors.length ===
      0
  ) {
    return true;
  }

  const expected =
    expectedAuthors
      .map(
        normalizeTitle
      )
      .filter(Boolean);

  const candidate =
    candidateAuthors
      .map(
        normalizeTitle
      )
      .filter(Boolean);

  return expected.some(
    (
      expectedAuthor
    ) =>
      candidate.some(
        (
          candidateAuthor
        ) =>
          candidateAuthor ===
            expectedAuthor ||
          candidateAuthor.includes(
            expectedAuthor
          ) ||
          expectedAuthor.includes(
            candidateAuthor
          )
      )
  );
}

export async function resolveGoogleBookRating(input: {
  googleBookId?: string | null;
  title: string;
  authors?: string[];
}): Promise<
  ResolvedGoogleBookRating | null
> {
  const cleanTitle =
    input.title.trim();

  if (
    !cleanTitle
  ) {
    return null;
  }

  const expectedAuthors =
    input.authors ??
    [];

  const requests:
    Promise<
      GoogleBookSearchItem[]
    >[] = [];

  if (
    input.googleBookId
  ) {
    requests.push(
      fetchGoogleBooksJson<
        GoogleBookSearchItem
      >(
        `https://www.googleapis.com/books/v1/volumes/${encodeURIComponent(
          input.googleBookId
        )}`
      )
        .then(
          (
            response
          ) => {
            if (
              !response.ok ||
              !response.data
            ) {
              return [];
            }

            return [
              response.data,
            ];
          }
        )
        .catch(
          () => []
        )
    );
  }

  const primaryAuthor =
    expectedAuthors[0]
      ?.trim() ??
    '';

  const query =
    primaryAuthor
      ? `intitle:"${cleanTitle}" inauthor:"${primaryAuthor}"`
      : `intitle:"${cleanTitle}"`;

  requests.push(
    fetchGoogleBooksJson<
      GoogleBooksResponse
    >(
      `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(
        query
      )}&maxResults=40&printType=books&projection=full`
    )
      .then(
        (
          response
        ) => {
          if (
            !response.ok ||
            !response.data
          ) {
            return [];
          }

          return (
            response.data.items ??
            []
          );
        }
      )
      .catch(
        () => []
      )
  );

  const groups =
    await Promise.all(
      requests
    );

  const candidates =
    mergeGoogleBookResults(
      ...groups
    )
      .filter(
        (
          book
        ) =>
          titlesRepresentSameWork(
            cleanTitle,
            book.volumeInfo
              .title
          ) &&
          authorsRepresentSameWork(
            expectedAuthors,
            book.volumeInfo
              .authors ??
              []
          )
      )
      .filter(
        (
          book
        ) => {
          const rating =
            Number(
              book.volumeInfo
                .averageRating
            );

          const count =
            Number(
              book.volumeInfo
                .ratingsCount
            );

          return (
            Number.isFinite(
              rating
            ) &&
            rating >
              0 &&
            Number.isFinite(
              count
            ) &&
            count >
              0
          );
        }
      )
      .sort(
        (
          a,
          b
        ) =>
          (
            b.volumeInfo
              .ratingsCount ??
            0
          ) -
          (
            a.volumeInfo
              .ratingsCount ??
            0
          )
      );

  const best =
    candidates[0];

  if (
    !best
  ) {
    return null;
  }

  return {
    averageRating:
      Number(
        best.volumeInfo
          .averageRating
      ),
    ratingsCount:
      Number(
        best.volumeInfo
          .ratingsCount
      ),
    volumeId:
      best.id,
  };
}


type HardcoverDiscoveryBook = {
  title: string;
  rating: number | null;
  usersCount: number | null;
  authors: string[];
};

type HardcoverDiscoveryResponse = {
  books?: HardcoverDiscoveryBook[];
  error?: string;
};

async function findHardcoverDiscoveryMatch(
  title: string,
  authors: string[]
): Promise<ResolvedHardcoverRating | null> {
  const functionNames = [
    'hardcover-trending',
    'hardcover-recent-releases',
  ];

  for (
    const functionName of
    functionNames
  ) {
    try {
      const {
        data,
        error,
      } =
        await supabase.functions.invoke(
          functionName,
          {
            body:
              functionName ===
              'hardcover-trending'
                ? {
                    days: 90,
                    poolSize: 100,
                  }
                : {
                    months: 18,
                    poolSize: 150,
                  },
          }
        );

      if (
        error
      ) {
        continue;
      }

      const response =
        data as
          HardcoverDiscoveryResponse;

      const match =
        (
          response?.books ??
          []
        ).find(
          (
            book
          ) =>
            titlesRepresentSameWork(
              title,
              book.title
            ) &&
            authorsRepresentSameWork(
              authors,
              book.authors ??
              []
            ) &&
            book.rating !==
              null &&
            Number.isFinite(
              book.rating
            ) &&
            book.rating >
              0
        );

      if (
        match &&
        match.rating !==
          null
      ) {
        return {
          rating:
            Number(
              match.rating
            ),
          ratingsCount:
            null,
          reviewsCount:
            null,
          usersCount:
            null,
          googleBookId:
            '',
        };
      }
    } catch {
      // Try the next existing Hardcover discovery source.
    }
  }

  return null;
}

export type ResolvedHardcoverRating = {
  rating: number;
  ratingsCount: number | null;
  reviewsCount: number | null;
  usersCount: number | null;
  googleBookId: string;
};

export async function resolveHardcoverRating(input: {
  googleBookId?: string | null;
  title: string;
  authors?: string[];
  isbns?: string[];
  allowGoogleLookup?: boolean;
  throwOnError?: boolean;
}): Promise<
  ResolvedHardcoverRating | null
> {
  const allowGoogleLookup =
    input.allowGoogleLookup !==
    false;

  const cleanTitle =
    input.title.trim();

  if (
    !cleanTitle
  ) {
    return null;
  }

  const expectedAuthors =
    input.authors ??
    [];

  const providedIsbns =
    Array.from(
      new Set(
        (
          input.isbns ??
          []
        )
          .map(
            (
              isbn
            ) =>
              isbn
                .replace(
                  /[^0-9Xx]/g,
                  ''
                )
                .toUpperCase()
          )
          .filter(
            Boolean
          )
      )
    );

  const groups:
    GoogleBookSearchItem[][] =
    [];

  if (
    providedIsbns.length ===
      0 &&
    allowGoogleLookup &&
    input.googleBookId
  ) {
    try {
      const response =
        await fetchGoogleBooksJson<
          GoogleBookSearchItem
        >(
          `https://www.googleapis.com/books/v1/volumes/${encodeURIComponent(
            input.googleBookId
          )}`
        );

      if (
        response.ok &&
        response.data
      ) {
        groups.push([
          response.data,
        ]);
      }
    } catch {
      // Fall through to the work-level search.
    }
  }

  if (
    providedIsbns.length ===
      0 &&
    allowGoogleLookup
  ) {
    const primaryAuthor =
      expectedAuthors[0]
        ?.trim() ??
      '';

    const query =
      primaryAuthor
        ? `intitle:"${cleanTitle}" inauthor:"${primaryAuthor}"`
        : `intitle:"${cleanTitle}"`;

    try {
      const response =
        await fetchGoogleBooksJson<
          GoogleBooksResponse
        >(
          `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(
            query
          )}&maxResults=40&printType=books&projection=full`
        );

      if (
        response.ok &&
        response.data
      ) {
        groups.push(
          response.data.items ??
          []
        );
      }
    } catch {
      // Use any exact-volume data already collected.
    }
  }

  const matchingBooks =
    mergeGoogleBookResults(
      ...groups
    )
      .filter(
        (
          book
        ) =>
          titlesRepresentSameWork(
            cleanTitle,
            book.volumeInfo
              .title
          ) &&
          authorsRepresentSameWork(
            expectedAuthors,
            book.volumeInfo
              .authors ??
              []
          )
      );

  const allIsbns =
    Array.from(
      new Set([
        ...providedIsbns,
        ...matchingBooks.flatMap(
          (
            book
          ) =>
            getBookIsbns(
              book
            )
        ),
      ])
    );

  const requestKey =
    input.googleBookId ??
    matchingBooks[0]?.id ??
    `${getCanonicalWorkTitle(
      cleanTitle
    )}::${normalizeTitle(
      expectedAuthors[0]
    )}`;

  const {
    data,
    error,
  } =
    await supabase.functions.invoke(
      'hardcover-search-popularity',
      {
        body: {
          allowTitleFallback:
            true,
          books: [
            {
              googleBookId:
                requestKey,
              title:
                cleanTitle,
              authors:
                expectedAuthors,
              isbns:
                allIsbns,
            },
          ],
        },
        timeout: 8000,
      }
    );

  const response = data as HardcoverSearchPopularityResponse | null;
  if (error || response?.error || !response?.popularity || typeof response.popularity !== 'object' || Array.isArray(response.popularity)) {
    if (input.throwOnError) throw error ?? new Error('Hardcover rating lookup was incomplete.');
    return null;
  }
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    console.info('[Novori cache] rating upstream', response.cacheTrace?.upstream ?? {});
  }

  const resolved =
    response?.popularity?.[
      requestKey
    ];

  if (response.incomplete && (resolved?.rating == null || resolved.rating <= 0) && input.throwOnError) {
    throw new Error('Hardcover rating lookup is temporarily unavailable.');
  }

  if (
    !resolved ||
    resolved.rating ===
      null ||
    !Number.isFinite(
      resolved.rating
    ) ||
    resolved.rating <=
      0
  ) {
    return null;
  }

  return {
    rating:
      resolved.rating,
    ratingsCount:
      resolved.ratingsCount ??
      null,
    reviewsCount:
      resolved.reviewsCount ??
      null,
    usersCount:
      resolved.usersCount ??
      null,
    googleBookId:
      requestKey,
  };
}
