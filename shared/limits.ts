/**
 * Limits checked on both sides: by the page before saving, so it can say what
 * is wrong, and by the server when validating the request.
 */

/** Analysis note as HTML, pasted images included: what the MEDIUMTEXT column note_html holds */
export const NOTE_MAX_BYTES = 16 * 1024 * 1024 - 1
