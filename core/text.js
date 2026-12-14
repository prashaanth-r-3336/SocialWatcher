'use strict';

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'", '&#39;': "'", '&#x2F;': '/', '&nbsp;': ' ' };

// Turns a small HTML fragment into plain text. The result is TEXT: the UI must always escape it.
function stripHtml(s) {
  if (typeof s !== 'string') return '';
  return s
    .replace(/<p>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|nbsp|#x27|#39|#x2F);/g, (m) => ENTITIES[m] || m)
    .replace(/\s+/g, ' ')
    .trim();
}

// Turns a Markdown or HTML-mixed body (a GitHub issue or pull request description) into short plain text.
// Drops HTML comments, code blocks, images, bold/italic marks, headings and table rules; keeps link text.
function markdownToText(s) {
  if (typeof s !== 'string') return '';
  const t = s
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/^\s*>+\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\|?[\s:|-]{3,}\|?\s*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(^|\s)_([^_\n]*)_(?=\s|$)/g, '$1$2');
  return stripHtml(t);
}

module.exports = { stripHtml, markdownToText };
