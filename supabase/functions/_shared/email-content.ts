import sanitizeHtml from "https://esm.sh/sanitize-html@2.14.0";
import { escapeHtml } from "./rentalEmail.ts";

export { escapeHtml };

/** Render untrusted plain text without allowing markup to become active. */
export function plainTextToHtml(value: unknown): string {
  return escapeHtml(String(value ?? "")).replace(/\r\n|\r|\n/g, "<br>");
}

/**
 * Preserve basic email formatting while removing active content, forms,
 * embedded documents, inline event handlers, styles, and unsafe links.
 */
export function sanitizeEmailHtml(value: unknown): string {
  return sanitizeHtml(String(value ?? ""), {
    allowedTags: [
      "p", "div", "span", "br", "strong", "b", "em", "i", "u", "s",
      "ul", "ol", "li", "blockquote", "a", "h1", "h2", "h3", "h4",
      "table", "thead", "tbody", "tr", "th", "td", "hr",
    ],
    allowedAttributes: { a: ["href", "title", "target", "rel"] },
    allowedSchemes: ["https", "http", "mailto", "tel"],
    allowProtocolRelative: false,
    transformTags: {
      a: (_tagName, attribs) => ({
        tagName: "a",
        attribs: { ...attribs, target: "_blank", rel: "noopener noreferrer nofollow" },
      }),
    },
  });
}

/** Only absolute HTTPS links are accepted for generated calls to action. */
export function safeHttpsUrl(value: unknown, fallback = ""): string {
  try {
    const url = new URL(String(value ?? ""));
    return url.protocol === "https:" ? url.toString() : fallback;
  } catch {
    return fallback;
  }
}
