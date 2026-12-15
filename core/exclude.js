'use strict';

// Accounts that are automation, not people: GitHub marks them with a [bot] suffix (github-actions[bot], dependabot[bot]).
const BOT = /\[bot\]$/i;
const isBotAuthor = (author) => typeof author === 'string' && BOT.test(author.trim());

// True when an item should be dropped before it is stored: it comes from a bot account, from an author the brand ignores
// (exact name, ignoring case), or it mentions an ignore word in its title or snippet (ignoring case).
function isExcluded(item, excludeTerms, excludeAuthors) {
  if (isBotAuthor(item.author)) return true;
  if (Array.isArray(excludeAuthors) && excludeAuthors.length && typeof item.author === 'string') {
    const a = item.author.trim().toLowerCase();
    if (excludeAuthors.some((x) => typeof x === 'string' && x.toLowerCase() === a)) return true;
  }
  if (!Array.isArray(excludeTerms) || !excludeTerms.length) return false;
  const text = `${item.title || ''} ${item.snippet || ''}`.toLowerCase();
  return excludeTerms.some((t) => typeof t === 'string' && t && text.includes(t.toLowerCase()));
}

module.exports = { isExcluded, isBotAuthor };
