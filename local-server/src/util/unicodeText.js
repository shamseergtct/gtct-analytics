/**
 * Letter / digit patterns that also work where JavaScript has no Unicode property support
 * (the Android tablet engine is built without ICU, so a /\p{L}/u literal is a syntax error there).
 * On the PC the exact \p{L} / \p{N} patterns are used; elsewhere a wide range of scripts
 * (Latin, Greek, Cyrillic, Arabic, Hebrew, Indic, Thai, CJK, Korean, …) is matched instead.
 */
function tryRegExp(source, flags) {
  try {
    return new RegExp(source, flags);
  } catch {
    return null;
  }
}

const LETTERS =
  "A-Za-z\\u00AA\\u00B5\\u00BA\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u03FF\\u0400-\\u052F" +
  "\\u0531-\\u0587\\u05D0-\\u05F2\\u0620-\\u064A\\u066E-\\u06D3\\u06D5\\u06E5\\u06E6\\u06EE\\u06EF\\u06FA-\\u06FF" +
  "\\u0710-\\u07B1\\u0904-\\u0939\\u093D\\u0950\\u0958-\\u0961\\u0971-\\u0D7F\\u0E01-\\u0E30\\u0E40-\\u0E46" +
  "\\u10A0-\\u10FF\\u1100-\\u11FF\\u1E00-\\u1FFF\\u3041-\\u30FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF" +
  "\\uF900-\\uFAFF\\uFB1D-\\uFDFB\\uFE70-\\uFEFC";
const DIGITS = "0-9\\u0660-\\u0669\\u06F0-\\u06F9\\u0966-\\u096F";

/** One letter (any language). */
export const LETTER = tryRegExp("\\p{L}", "u") || new RegExp(`[${LETTERS}]`);
/** Runs of characters that are neither letters nor digits (global). */
export const NOT_LETTER_OR_DIGIT_RUNS = tryRegExp("[^\\p{L}\\p{N}]+", "gu") || new RegExp(`[^${LETTERS}${DIGITS}]+`, "g");
/** A letter at the start of the text or after a space (global), for Title Case. */
export const WORD_START_LETTER = tryRegExp("(^|\\s)\\p{L}", "gu") || new RegExp(`(^|\\s)[${LETTERS}]`, "g");
